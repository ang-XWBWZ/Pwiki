import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeSync, mkdtempSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WikiEngine } from "../../WikiEngine.js";
import { bm25DbFile, sourceIndexFile } from "../../config.js";
import { getContent } from "../content-cache.js";
import { getFileState, computeMD5, updateFileState } from "../file-manifest.js";
import { readBm25Index } from "../bm25.js";
import { getEmbeddings, getChunkInfo, setVectorData } from "../store-vectors.js";

let root: string;
let source: string;
let id: string;
let engine: WikiEngine;
const file = (path: string) => join(source, path);
const write = (path: string, value: string) => writeFileSync(file(path), value);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pwiki-refresh-"));
  source = join(root, "notes");
  mkdirSync(source);
  engine = new WikiEngine({ basePath: join(root, "data") });
  engine.addSource(source);
  id = engine.sourceRefs[0].id;
  write("a.md", "# A\nOldKeyword");
  write("b.md", "# B\nRemoveMe");
  write("c.md", "# C\nKeepThis");
  await engine.loadSource(source);
});

afterEach(async () => {
  await engine.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe("source synchronization", () => {
  it("publishes new source snapshots atomically for readers with the old file open", async () => {
    const path = sourceIndexFile(id);
    const expected = readFileSync(path);
    const oldReader = openSync(path, "r");
    try {
      write("a.md", "# A\nReindexedEvidence");
      expect((await engine.refreshSource(id)).index).toBe("updated");
      expect(readFileSync(oldReader)).toEqual(expected);
      expect(readFileSync(path)).not.toEqual(expected);
      expect((await engine.search("ReindexedEvidence", "keyword", { source: id }))[0]?.relPath).toBe("a.md");
    } finally {
      closeSync(oldReader);
    }
  });

  it("previews changes without touching cached content or stored indexes, including preserved mtimes", async () => {
    const original = readFileSync(sourceIndexFile(id));
    const stamp = statSync(file("a.md")).mtime;
    write("a.md", "# A\nNewKeyword");
    utimesSync(file("a.md"), stamp, stamp);
    unlinkSync(file("b.md"));
    write("new.md", "# New\nAddedKeyword");

    const changes = await engine.checkChanges(id);
    expect(changes).toMatchObject({ added: 1, modified: 1, removed: 1, unchanged: 1, omitted: 0 });
    expect(changes.changes).toEqual(expect.arrayContaining([
      { path: "a.md", kind: "modified" },
      { path: "b.md", kind: "removed" },
      { path: "new.md", kind: "added" },
    ]));
    expect(getContent("a.md", source)).toContain("OldKeyword");
    expect(readFileSync(sourceIndexFile(id))).toEqual(original);
    expect((await engine.context({ query: "OldKeyword" })).passages).toEqual([]);
    const applied = await engine.refreshSource(id);
    expect(applied).toMatchObject({ ...changes, index: "updated" });
    expect((await engine.checkChanges()).changes).toEqual([]);
    const incremental = readBm25Index(id);
    expect(incremental?.N).toBe(3);
    expect(incremental?.terms.oldkeyword).toBeUndefined();
    expect(incremental?.terms.removeme).toBeUndefined();
    expect(incremental?.terms.newkeyword.df).toBe(1);
    const before = await engine.search("AddedKeyword", "keyword", { source: id });
    expect(before[0].relPath).toBe("new.md");
    expect((await engine.refreshSource(id, { full: true })).index).toBe("rebuilt");
    expect(readBm25Index(id)).toEqual(incremental);
    expect(await engine.search("AddedKeyword", "keyword", { source: id })).toEqual(before);
  });

  it("leaves an unchanged database intact, recovers a missing database and handles renamed files", async () => {
    const stamp = statSync(bm25DbFile(id)).mtimeMs;
    expect((await engine.refreshSource(id)).index).toBe("unchanged");
    expect(statSync(bm25DbFile(id)).mtimeMs).toBe(stamp);
    unlinkSync(bm25DbFile(id));
    expect((await engine.refreshSource(id)).index).toBe("rebuilt");
    renameSync(file("b.md"), file("moved.md"));
    expect(await engine.refreshSource(id)).toMatchObject({ added: 1, removed: 1, unchanged: 2 });
    expect((await engine.search("RemoveMe", "keyword")).map(h => h.relPath)).toEqual(["moved.md"]);
  });

  it("expires changed derivatives, removes deleted vectors and preserves unchanged vectors and notes", async () => {
    const entries: Record<string, number[]> = {};
    for (const path of ["a.md", "b.md", "c.md"]) {
      const md5 = computeMD5(readFileSync(file(path), "utf8"));
      updateFileState(path, { md5, semanticMd5: md5, llmCompiled: true, llmCompiledMd5: md5, hasSemanticVectors: true }, id);
      entries[path + "###0"] = [1, 0];
    }
    entries["b.md###llm"] = [1, 0];
    setVectorData({ entries, model: "test", dim: 2, chunkInfo: { "b.md###llm": { heading: "Old", level: 0 } } }, id);
    const input = { key: "policy", decision: "Keep original.", citation: (await engine.context({ query: "OldKeyword" })).passages[0].citation };
    engine.remember(input);
    write("a.md", "# Changed\nNewKeyword");
    unlinkSync(file("b.md"));
    await engine.refreshSource(id, { keywordOnly: true });
    expect(getFileState("a.md", id)).toMatchObject({ llmCompiled: false, hasSemanticVectors: false });
    expect(getFileState("b.md", id)).toBeUndefined();
    expect(getFileState("c.md", id)?.llmCompiled).toBe(true);
    expect(getEmbeddings(id)["c.md###0"]).toEqual([1, 0]);
    expect(getEmbeddings(id)["b.md###0"]).toBeUndefined();
    expect(getChunkInfo(id)["b.md###llm"]).toBeUndefined();
    const overview = await engine.context();
    expect(overview.decisions[0].state).toBe("review");
    expect(overview.decisions[0].decision).toBeUndefined();
  });

  it("caps the list of changes without limiting the update, including an empty source", async () => {
    for (let i = 0; i < 28; i++) write(`extra-${i}.md`, "# Extra\nShared");
    const changes = await engine.checkChanges();
    expect(changes.changes).toHaveLength(20);
    expect(changes.omitted).toBe(8);
    expect((await engine.refreshSource(id)).files).toBe(31);
    expect(readBm25Index(id)?.terms.shared.df).toBe(28);
    for (const entry of engine.listFiles(id)) unlinkSync(file(entry.relPath));
    expect((await engine.refreshSource(id)).removed).toBe(31);
    expect(readBm25Index(id)?.N).toBe(0);
    expect(engine.status().sourceStates[0].files).toBe(0);
  });
});
