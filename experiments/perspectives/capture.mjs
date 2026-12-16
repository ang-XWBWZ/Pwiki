// Capture actual stdio MCP evidence for a synthetic M6 evaluation suite.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url));
const ids = ["A", "B"];
const safePath = /^(?!.*[\\:\x00-\x1f\x7f])[^/]+(?:\/[^/]+)*\.md$/iu;
const empty = (item, id) => !item.items.some(entry => entry.id === id);
const assertNoRecord = (perspective, record) => {
  assert(empty(perspective, record.id), "unexpected visible history: " + record.id);
};

async function capture(test) {
  const temp = await mkdtemp(join(tmpdir(), "pwiki-perspective-eval-"));
  const project = join(temp, "project");
  const home = join(temp, "wiki");
  const foreign = join(temp, "other-project");
  const client = new Client({ name: "pwiki-perspective-eval", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [server], cwd: temp, stderr: "pipe",
    env: { WIKI_HOME: home, WIKI_MODELS_DIR: join(temp, "models"), PWIKI_ENABLE_PERSPECTIVES: "1" },
  });
  let diagnostics = "";
  transport.stderr.on("data", chunk => { diagnostics += chunk; });
  try {
    const query = test.query.trim();
    const keyword = query.length <= 80 ? query : query.split(/\s+/u).find(term => term.length <= 80);
    assert(keyword, "query requires a keyword of at most 80 characters");
    for (const [path, data] of Object.entries(test.documents)) {
      assert(safePath.test(path) && !path.split("/").some(seg => seg === "." || seg === ".."), "invalid fixture path");
      const file = join(project, path);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, data, { mode: 0o600 });
    }
    await mkdir(foreign);
    await writeFile(join(foreign, "guide.md"), "# Synthetic foreign project\n");
    await client.connect(transport);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert(!result.isError && result.structuredContent, name + ": " + JSON.stringify(result.content));
      return result.structuredContent;
    };
    const { sourceId } = await call("wiki_load", { path: project });
    const { sourceId: otherId } = await call("wiki_load", { path: foreign });
    assert.notEqual(sourceId, otherId);
    // Read the known synthetic originals once, independently of each perspective.
    // Keyword passages may only contain the heading, so use the same tool-derived
    // full source text in every arm rather than filling gaps from history.
    const originals = [];
    for (const path of Object.keys(test.documents).sort()) {
      const original = await call("wiki_read_entry", { source: sourceId, path });
      assert.equal(original.path, path);
      assert.equal(original.sourceId, sourceId);
      originals.push(original);
    }
    const byPath = new Map(originals.map(original => [original.path, original]));
    const records = [];
    const flags = new Map();
    for (const personaId of ids) {
      for (const [i, entry] of test.profiles[personaId].entries()) {
        const id = `${personaId}-record-${i + 1}`;
        const common = { id, personaId, summary: entry.summary, applicability: entry.applicability, keywords: [keyword] };
        flags.set(id, { stale: entry.stale, wrongScope: entry.wrongScope });
        if (entry.path) {
          assert(Object.hasOwn(test.documents, entry.path), "reference not in fixture");
          const { reference: { contentHash } } = byPath.get(entry.path);
          const hash = entry.stale ? (contentHash[0] === "0" ? "1" : "0") + contentHash.slice(1) : contentHash;
          records.push({ ...common, scope: "project", sourceId, ...(entry.wrongScope && { deviceId: "another-device" }),
            reference: { path: entry.path, contentHash: hash } });
        } else {
          assert(!entry.stale, "stale record requires a document path");
          records.push({ ...common, scope: "portable", publicationId: id, allowedSourceIds: [entry.wrongScope ? otherId : sourceId] });
        }
      }
    }
    const profileDir = join(home, "perspectives");
    await mkdir(profileDir, { mode: 0o700 });
    await writeFile(join(profileDir, "v1.json"), JSON.stringify({
      version: 1, personas: ids.map(id => ({ id, label: id })), records,
    }), { mode: 0o600 });
    const args = { source: sourceId, query, mode: "keyword" };
    const regular = await call("wiki_context", args);
    assert(regular.passages.length > 0, "query yielded no baseline evidence");
    const arms = { OFF: { baseline: regular, originals, perspective: null } };
    for (const personaId of ids) {
      const { baseline, perspective } = await call("wiki_perspective", { ...args, personaId, deviceId: "lab" });
      assert.deepEqual(baseline, regular, `baseline changed in ${test.id} ${personaId}`);
      for (const record of records) {
        const { stale, wrongScope } = flags.get(record.id);
        const withheld = perspective.withheld.find(entry => entry.id === record.id);
        if (record.personaId !== personaId || wrongScope) {
          assertNoRecord(perspective, record);
          assert.equal(withheld, undefined, "out-of-scope history was disclosed: " + record.id);
        } else if (stale) {
          assertNoRecord(perspective, record);
          assert.deepEqual(withheld, { id: record.id, state: "review" });
        } else {
          assert(!empty(perspective, record.id), "expected history missing (check the default prose budget): " + record.id);
        }
      }
      arms[personaId] = { baseline, originals, perspective };
    }
    assert.deepEqual(await call("wiki_context", args), regular);
    return { id: test.id, arms };
  } finally {
    try { await client.close(); }
    finally { await rm(temp, { recursive: true, force: true }); }
    assert.equal(diagnostics, "", "MCP emitted unexpected diagnostics");
  }
}

const [, , suitePath, output] = process.argv;
if (!suitePath || !output) throw new Error("Usage: node capture.mjs SUITE OUT");
const { cases } = JSON.parse(await readFile(suitePath, "utf8"));
assert(Array.isArray(cases) && cases.length > 0 && new Set(cases.map(test => test.id)).size === cases.length,
  "expected nonempty suite with unique case IDs");
const captured = [];
for (const test of cases) {
  try { captured.push(await capture(test)); }
  catch (error) { throw new Error("Capture failed in " + test.id, { cause: error }); }
}
await writeFile(output, JSON.stringify({ cases: captured }, null, 2) + "\n");
console.log(`Captured ${captured.length} paired OFF/A/B evidence bundles through the local MCP server.`);
