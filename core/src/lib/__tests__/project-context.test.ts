import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WikiEngine } from "../../WikiEngine.js";
import { cacheSize } from "../content-cache.js";
import { updateFileState } from "../file-manifest.js";
import { setEmbeddings } from "../store-vectors.js";
import { getCurrentModel } from "../model-registry.js";

let root: string;
let source: string;
let engine: WikiEngine;
const path = "docs/changes.md";
const original = "# Wiki\r\n\r\n## Release\r\n\r\nUse wiki_area_write\r\n回读并校验 contentHash。\r\n";
const query = "wiki_area_write 怎么校验写入结果";

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pwiki-context-"));
  source = join(root, "notes");
  mkdirSync(join(source, "docs"), { recursive: true });
  writeFileSync(join(source, path), original);
  engine = new WikiEngine({ basePath: join(root, "home") });
  engine.addSource(source);
  await engine.loadSource(source);
});

afterEach(async () => {
  await engine.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe("project context", () => {
  it("isolates a new home in the same process and discards cached text", () => {
    expect(cacheSize()).toBeGreaterThan(0);
    const second = new WikiEngine({ basePath: join(root, "second") });
    expect(second.sources).toEqual([]);
    expect(cacheSize()).toBe(0);
    expect(second.status().files).toBe(0);
  });

  it("returns distinct weighted evidence and stable one-based citations for both modes", async () => {
    for (const mode of ["keyword", "hybrid"] as const) {
      const [hit] = await engine.search(query, mode);
      expect(hit.snippet).toContain("contentHash");
      const { passages } = await engine.context({ query, mode, pathPrefix: "docs" });
      expect(passages[0].citation).toMatchObject({ path, sourceId: hit.sourceId });
      const { startLine, endLine } = passages[0].citation;
      expect(passages[0].text).toBe(original.split(/\r?\n/).slice(startLine - 1, endLine).join("\n"));
    }
    expect((await engine.context({ query, pathPrefix: "other" })).passages).toEqual([]);
    await expect(engine.context({ query, source: "unknown" })).rejects.toThrow();
    await expect(engine.context({ query, pathPrefix: "../other" })).rejects.toThrow();
  });

  it("keeps late identifiers visible within the excerpt budget", async () => {
    await engine.modifyEntry(source, path, "x ".repeat(200) + "LateIdentifier" + " y".repeat(200));
    const result = await engine.context({ query: "LateIdentifier", budget: 100 });
    expect(result.used).toBeLessThanOrEqual(100);
    expect(result.truncated).toBe(true);
    expect(result.passages[0].text).toContain("LateIdentifier");
    await expect(engine.context({ query, limit: 0 })).rejects.toThrow();
    await expect(engine.context({ query, budget: -1 })).rejects.toThrow();
  });

  it("invalidates remembered guidance on rename, external edit or missing source and preserves the index", async () => {
    const [ref] = engine.sourceRefs;
    const { citation } = (await engine.context({ query })).passages[0];
    const input = { key: "verify", decision: "Verify the saved note.", citation };
    const saved = engine.remember(input);
    expect(engine.remember(input).saved).toBe(false);
    expect(() => engine.remember({ ...input, decision: "Replace" })).toThrow(/revision/);
    expect(readFileSync(join(source, path), "utf8")).toBe(original);
    expect(await engine.renameEntry(path, "New", ref.id)).toBe(true);
    const overview = await engine.context();
    expect(overview.decisions[0].state).toBe("review");
    expect(overview.decisions[0].decision).toBeUndefined();
    expect(overview.refresh).toEqual([]);
    const fresh = (await engine.context({ query })).passages[0].citation;
    engine.remember({ ...input, citation: fresh, previousRevision: saved.revision });
    writeFileSync(join(source, path), "Edited externally");
    expect((await engine.context({ query })).refresh).toEqual([path]);
    expect(() => engine.remember({ ...input, citation: fresh })).toThrow(/out of date/);
    renameSync(source, source + "-moved");
    await expect(engine.loadSource(source)).rejects.toThrow();
    expect(engine.status().sourceStates[0]).toMatchObject({ files: 1, available: false });
    expect((await engine.context()).decisions).toEqual([]); // No host duplicate when the entire repository is absent.
  });

  it("counts complete embedded files, excluding partial vectors and LLM-only summaries", () => {
    const [{ id }] = engine.sourceRefs;
    const model = getCurrentModel();
    const vector = Array(model.dim).fill(0);
    updateFileState(path, { hasSemanticVectors: true, astChunkCount: 2, md5: "v1" }, id);
    setEmbeddings({ [path + "###0"]: vector, [path + "###llm"]: vector }, model.hfRepo, model.dim, id);
    expect(engine.status().sourceStates[0]).toMatchObject({ embeddings: 2, files: 1, embeddedFiles: 0 });
    setEmbeddings({ [path + "###0"]: vector, [path + "###1"]: vector }, model.hfRepo, model.dim, id);
    expect(engine.status().sourceStates[0].embeddedFiles).toBe(1);
  });
});
