import assert from "node:assert/strict";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { decisionNote, reopen } from "./decision.mjs";
import { selectPassage } from "./passage.mjs";
import { sandbox } from "./sandbox.mjs";

const hit = {
  keywordEvidence: { matchedTerms: [
    { term: "wiki", contribution: 1 },
    { term: "area_write", contribution: 3 },
    { term: "校验", contribution: 2 },
  ] },
};

test("score distinct visible terms and retain 1-based locations", () => {
  const content = ["wiki wiki wiki wiki wiki", "", "", "AREA_WRITE", "校验", "end"].join("\r\n");
  const passage = selectPassage(content, hit);
  assert.deepEqual(passage, {
    kind: "keyword", startLine: 3, matchLine: 4, endLine: 5,
    excerpt: "L3: \nL4: AREA_WRITE\nL5: 校验",
  });
});

test("do not invent evidence for metadata hits or matches outside the preview", () => {
  assert.equal(selectPassage("wiki", {}), null);
  assert.equal(selectPassage("x".repeat(100) + "area_write", hit), null);
  assert.equal(selectPassage("unrelated", hit), null);
  assert.equal(selectPassage("wiki\n\n\nwiki", hit).matchLine, 1);
});

test("reopen a saved reference against disk, even with a warm cache and duplicate paths", async () => {
  await sandbox(async (engine, source) => {
    const area = "pwiki/test";
    const file = "mcp/README.md";
    const hits = await engine.search("wiki_modify_entry 回读仓库原文 contentHash", "keyword", { source: source.id });
    const selected = hits.find(h => h.relPath === file);
    const { content } = engine.readEntry(file, source.id);
    const passage = selectPassage(content, selected);
    const note = decisionNote("Check the returned hash.", selected, passage, content);
    const saved = engine.writeKnowledgeArea(area, note);
    const read = () => reopen(engine, area, source.id);
    assert.equal(read().state, "unchanged");
    assert.match(read().evidence, /contentHash/);

    const other = join(dirname(source.path), "unrelated");
    mkdirSync(join(other, "mcp"), { recursive: true });
    writeFileSync(join(other, file), content);
    engine.addSource(other);
    await engine.loadSource(other);
    const otherId = engine.sourceRefs.find(ref => ref.path === other).id;
    assert.deepEqual(reopen(engine, area, otherId), { state: "out-of-scope" });

    const path = join(source.path, file);
    writeFileSync(path, content + "\nAn unrelated change.\n");
    assert.equal(read().state, "review");
    assert.equal(read().decision, undefined);
    assert.equal(read().evidence, undefined);
    await engine.loadSource(source.path);
    assert.equal(read().state, "review");
    renameSync(path, path + ".moved");
    assert.equal(read().state, "unavailable");
    await engine.loadSource(source.path);
    assert.equal(read().state, "unavailable");
    assert.equal(engine.readKnowledgeArea(area).contentHash, saved.contentHash);
  });
});

test("missing or malformed citations never return a decision", async () => {
  await sandbox(async (engine, source) => {
    const area = "pwiki/test";
    const read = () => reopen(engine, area, source.id);
    assert.deepEqual(read(), { state: "unlinked" });
    engine.writeKnowledgeArea(area, "Ordinary Markdown.");
    assert.deepEqual(read(), { state: "unlinked" });
    const file = { relPath: "README.md", sourceId: source.id };
    const { content } = engine.readEntry(file.relPath, source.id);
    const invalid = decisionNote("Bad range.", file, { startLine: 3, endLine: 2 }, content);
    engine.writeKnowledgeArea(area, invalid);
    assert.deepEqual(read(), { state: "unlinked" });
  });
});
