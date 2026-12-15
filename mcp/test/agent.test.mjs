import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const cli = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
const note = "# Wiki\n\nIntro\n\n## Updating a note\nUse wiki_area_write.\n回读并校验 contentHash。\n";
const query = "wiki_area_write 怎么校验写入结果";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pwiki-agent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "project 文档");
  mkdirSync(join(project, "docs"), { recursive: true });
  const file = join(project, "docs", "guide.md");
  writeFileSync(file, note);
  return { dir, project, file, env: { WIKI_HOME: join(dir, "wiki"), WIKI_MODELS_DIR: join(dir, "models") } };
}

async function connect(env, run, launch = { command: process.execPath, args: [server] }) {
  const client = new Client({ name: "fresh-agent", version: "1" });
  const transport = new StdioClientTransport({ ...launch, env, stderr: "pipe" });
  let diagnostics = "";
  transport.stderr.on("data", data => { diagnostics += data; });
  client.onerror = error => { diagnostics += String(error); };
  await client.connect(transport);
  const call = async (name, args = {}, expectedError = false) => {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(r.isError), expectedError, name + " " + r.content[0]?.text);
    assert(r.structuredContent, name);
    return r.structuredContent;
  };
  try { return await run(call, client); }
  finally {
    await client.close();
    assert.equal(diagnostics, "");
  }
}

test("CLI-generated configuration launches an agent without relying on its cwd or shell", async t => {
  const { project, dir, env } = fixture(t);
  const config = JSON.parse(execFileSync(process.execPath, [cli, "connect", project], {
    cwd: dir, env: { ...env, LLM_API_KEY: "must-not-be-exported" },
  }));
  assert(!JSON.stringify(config).includes("must-not-be-exported"));
  assert(!existsSync(env.WIKI_HOME));
  const settings = config.mcpServers.pwiki;
  const citation = await connect(settings.env, async call => {
    assert.equal((await call("wiki_status")).state, "keyword");
    const r = await call("wiki_context", { query });
    return r.passages[0].citation;
  }, { ...settings, cwd: dir });
  const saved = execFileSync(process.execPath, [cli, "remember", "check", "Review the returned hash",
    "--source", citation.sourceId, "--path", citation.path, "--hash", citation.contentHash,
    "--lines", `${citation.startLine}-${citation.endLine}`], { cwd: dir, env });
  assert.match(String(saved), /Saved/);
  await connect(settings.env, async call => {
    assert.equal((await call("wiki_context")).decisions[0].decision, "Review the returned hash");
  }, { ...settings, cwd: dir });
});

test("an empty install tells an agent what to do and serves citations without models", async t => {
  const { env, project, dir } = fixture(t);
  await connect(env, async (call, client) => {
    assert.match(client.getInstructions(), /wiki_status first/);
    const { tools } = await client.listTools();
    const catalog = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    for (const [name, text] of Object.entries({
      wiki_status: "Call this first", wiki_search: "Use wiki_read_entry on top results",
      wiki_load: "After loading, call wiki_refresh", wiki_refresh: "Required after wiki_load for hybrid/semantic",
    })) assert(catalog[name].description.includes(text));
    for (const name of ["wiki_status", "wiki_context", "wiki_search", "wiki_read_entry", "wiki_read_context", "wiki_area_read", "wiki_list_models"]) {
      assert.equal(catalog[name].annotations.readOnlyHint, true, name);
    }
    assert.equal(catalog.wiki_remember.annotations.readOnlyHint, false);
    const status = await call("wiki_status");
    assert.equal(status.state, "empty");
    assert.match(status.next, /wiki_load/);
    assert.equal((await call("wiki_context", {}, true)).code, "NO_SOURCE");
    assert.equal((await call("wiki_load", { path: join(dir, "missing") }, true)).code, "INVALID_DIRECTORY");
    const loaded = await call("wiki_load", { path: project });
    assert.equal(loaded.state, "keyword");
    assert(loaded.sourceId);
    assert.equal((await call("wiki_load", { path: project })).added, false);
    const result = await call("wiki_context", { query });
    const { citation, text } = result.passages[0];
    assert.equal(citation.sourceId, loaded.sourceId);
    assert.equal(citation.path, "docs/guide.md");
    assert.match(text, /contentHash/);
    assert.equal((await call("wiki_search", { query })).mode, "hybrid");
    assert.equal((await call("wiki_context", { query, mode: "semantic" }, true)).code, "SEMANTIC_OFF");
    assert.equal((await call("wiki_read_entry", { path: citation.path })).content, note);
    const noResults = await call("wiki_context", { query: "zzzxxxyyy" });
    assert.deepEqual(noResults.passages, []);
    assert.match(noResults.next, /No verified/);
    assert((await call("wiki_list_models")).models.length > 0);
    const guide = await client.readResource({ uri: "pwiki://guide/operations" });
    assert.match(guide.contents[0].text, /wiki_context/);
    const prompt = await client.getPrompt({ name: "pwiki-search-workflow", arguments: { query } });
    assert.match(prompt.messages[0].content.text, /wiki_context/);
  });
});

test("a configured source supports review, restart, conflict detection and external edits", async t => {
  const { env, project, file } = fixture(t);
  const options = { ...env, WIKI_SOURCE: project };
  const decision = "Always verify the note after writing it.";
  const previous = await connect(options, async call => {
    const status = await call("wiki_status");
    assert.equal(status.files, 1);
    assert.equal(status.state, "keyword");
    const { citation } = (await call("wiki_context", { query })).passages[0];
    const args = { key: "verify", decision, citation };
    const saved = await call("wiki_remember", args);
    assert(saved.saved);
    assert.equal((await call("wiki_remember", args)).saved, false);
    await call("wiki_remember", { ...args, decision: "Conflicting edit" }, true);
    return { ...args, previousRevision: saved.revision };
  });
  const resume = JSON.parse(execFileSync(process.execPath, [cli, "resume", "--json"], { env: options }));
  assert.equal(resume.decisions[0].decision, decision);
  await connect(options, async call => {
    const resumed = await call("wiki_context");
    assert.equal(resumed.decisions[0].state, "unchanged");
    assert.equal(resumed.decisions[0].decision, decision);
    assert.equal((await call("wiki_context", { pathPrefix: "other" })).decisions.length, 0);
    writeFileSync(file, note + "Updated\n");
    const stale = await call("wiki_context", { query });
    assert.deepEqual(stale.passages, []);
    assert.deepEqual(stale.refresh, ["docs/guide.md"]);
    assert.equal(stale.decisions[0].state, "review");
    assert(!JSON.stringify(stale).includes(decision));
    assert.match((await call("wiki_read_entry", { path: "docs/guide.md" })).content, /Updated/);
    await call("wiki_remember", previous, true);
    await call("wiki_refresh", { source: previous.citation.sourceId });
    assert.equal((await call("wiki_context")).decisions[0].state, "review");
    const { citation } = (await call("wiki_context", { query })).passages[0];
    assert((await call("wiki_remember", { ...previous, citation })).saved);
    renameSync(file, file + ".moved");
    const missing = await call("wiki_context");
    assert.equal(missing.decisions[0].state, "unavailable");
    assert(!JSON.stringify(missing).includes(decision));
  });
});

test("external edits can be previewed read-only, then indexed on reconnect without approving decisions", async t => {
  const { env, project, file } = fixture(t);
  const options = { ...env, WIKI_SOURCE: project };
  await connect(options, async call => {
    const loaded = await call("wiki_status", { checkChanges: true });
    assert.equal(loaded.onConnect.added, 1);
    assert.equal(loaded.changes.unchanged, 1);
    const { citation } = (await call("wiki_context", { query })).passages[0];
    await call("wiki_remember", { key: "previous", decision: "Old guidance", citation });
    writeFileSync(file, "# Updated\n\nCopperRecord");
    writeFileSync(join(project, "new.md"), "# New\n\nOrchidRecord");
    const preview = await call("wiki_status", { checkChanges: true });
    assert.equal(preview.changes.added, 1);
    assert.equal(preview.changes.modified, 1);
    assert.match(preview.next, /wiki_refresh/);
    const inspected = JSON.parse(execFileSync(process.execPath, [cli, "status", "--check", "--json"], { env: options }));
    assert.deepEqual(inspected.changes, preview.changes);
    assert.equal((await call("wiki_status")).files, 1);
    assert.deepEqual((await call("wiki_context", { query: "OrchidRecord" })).passages, []);
    const stale = await call("wiki_search", { query });
    assert.deepEqual(stale.results, []);
    assert.equal(stale.refresh[0].path, "docs/guide.md");
    assert(!JSON.stringify(stale).includes("contentHash"));
  });
  await connect(options, async call => {
    const status = await call("wiki_status", { checkChanges: true });
    assert.equal(status.files, 2);
    assert.equal(status.onConnect.modified, 1);
    assert.equal(status.onConnect.added, 1);
    assert.equal(status.changes.unchanged, 2);
    const overview = await call("wiki_context");
    assert.equal(overview.decisions[0].state, "review");
    assert(!JSON.stringify(overview).includes("Old guidance"));
    assert.equal((await call("wiki_context", { query: "OrchidRecord" })).passages[0].citation.path, "new.md");
    assert.equal((await call("wiki_context", { query: "CopperRecord" })).passages[0].citation.path, "docs/guide.md");
    assert.equal((await call("wiki_refresh")).changes.index, "unchanged");
    assert.equal((await call("wiki_refresh", { full: true })).changes.index, "rebuilt");
  });
});

test("same paths never silently select a project, and compilation status is bounded", async t => {
  const { env, project, dir } = fixture(t);
  const other = join(dir, "other");
  mkdirSync(join(other, "docs"), { recursive: true });
  writeFileSync(join(other, "docs/guide.md"), "# Other\nOTHERONLY");
  for (let i = 0; i < 22; i++) writeFileSync(join(other, `${i}.md`), "# Extra");
  await connect(env, async call => {
    const a = await call("wiki_load", { path: project });
    const b = await call("wiki_load", { path: other });
    assert.equal((await call("wiki_status")).state, "choose_source");
    const scoped = await call("wiki_status", { source: a.sourceId, checkChanges: true });
    assert.equal(scoped.sources.length, 1);
    assert.equal(scoped.files, 1);
    assert.equal(scoped.changes.unchanged, 1);
    assert.equal((await call("wiki_context", { query }, true)).code, "CHOOSE_SOURCE");
    await call("wiki_read_entry", { path: "docs/guide.md" }, true);
    assert.deepEqual((await call("wiki_context", { source: a.sourceId, query: "OTHERONLY" })).passages, []);
    const results = await call("wiki_context", { source: b.sourceId, query: "OTHERONLY", pathPrefix: "docs" });
    assert.equal(results.passages[0].citation.sourceId, b.sourceId);
    const compilation = await call("wiki_compile_status", { source: b.sourceId, uncompiledOnly: true });
    assert.equal(compilation.paths.length, 20);
    assert.equal(compilation.omitted, 3);
    await call("wiki_search", { query, source: "missing" }, true);
    await call("wiki_unload", { path: "ther" }, true);
    assert.equal((await call("wiki_status")).sources.length, 2);
  });
});

test("unavailable configured project is actionable and never falls back to another project", async t => {
  const { env, dir, project } = fixture(t);
  await connect(env, call => call("wiki_load", { path: project }));
  await connect({ ...env, WIKI_SOURCE: join(dir, "unavailable") }, async call => {
    assert.equal((await call("wiki_status")).state, "setup_error");
    assert.equal((await call("wiki_context", { query }, true)).code, "SETUP_ERROR");
    await call("wiki_search", { query }, true);
  });
});

test("an unusable data directory still allows discovery and a recovery hint", async t => {
  const { file, env } = fixture(t);
  await connect({ ...env, WIKI_HOME: file }, async (call, client) => {
    assert((await client.listTools()).tools.some(tool => tool.name === "wiki_status"));
    const status = await call("wiki_status");
    assert.equal(status.state, "setup_error");
    assert.match(status.next, /WIKI_HOME/);
    assert.equal((await call("wiki_context", {}, true)).code, "HOME_UNAVAILABLE");
  });
});

test("local BGE covers all files and supplies semantic passages after refresh", {
  skip: !process.env.PWIKI_TEST_MODELS_DIR && "Set PWIKI_TEST_MODELS_DIR to use a local BGE model",
}, async t => {
  const { env, project } = fixture(t);
  const models = process.env.PWIKI_TEST_MODELS_DIR;
  for (const name of ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"]) {
    assert(existsSync(join(models, "bge-base-zh-v1.5", name)));
  }
  writeFileSync(join(project, "readme.md"), "# Overview\n\n这里介绍项目。");
  const options = { ...env, WIKI_MODELS_DIR: models, WIKI_SOURCE: project };
  await connect(options, async call => {
    const loaded = await call("wiki_status");
    assert.equal(loaded.state, "keyword");
    await call("wiki_enable_semantic", { enabled: true, modelId: "bge-base-zh-v1.5" });
    assert.equal((await call("wiki_status")).state, "partial");
    const refreshed = await call("wiki_refresh", { source: loaded.sourceId });
    assert.equal(refreshed.state, "hybrid");
    assert.equal(refreshed.sources[0].embeddedFiles, 2);
    assert(refreshed.embeddings > 2);
    const context = await call("wiki_context", { query });
    assert(context.semanticMatches);
    assert(context.passages.some(p => p.kind === "semantic"));
    assert(context.passages.some(p => p.text.includes("contentHash")));
    const unchanged = await call("wiki_refresh");
    assert.equal(unchanged.changes.generatedChunks, 0);
    writeFileSync(join(project, "readme.md"), "# Overview\n\n新项目说明。");
  });
  await connect(options, async call => {
    const status = await call("wiki_status");
    assert.equal(status.onConnect.modified, 1);
    assert.equal(status.state, "partial");
    assert.equal(status.sources[0].embeddedFiles, 1);
    await call("wiki_read_chunk", { source: status.sourceId, path: "readme.md", chunkIndex: 0 }, true);
    const refreshed = await call("wiki_refresh");
    assert.equal(refreshed.state, "hybrid");
    assert(refreshed.changes.generatedChunks > 0);
  });
});
