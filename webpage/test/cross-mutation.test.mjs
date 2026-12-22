import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startPwikiWebpage } from "../dist/server.js";

const original = "# Thresholds\n\nApproved limit is 32 MB.\n";
const newer = "# Thresholds\n\nApproved limit is 32 MiB.\n";

for (const [method, path, data] of [
  ["PATCH", "/entry/title", { title: "Replaced title" }],
  ["POST", "/entry/move", { newRelPath: "relocated.md" }],
  ["DELETE", "/entry", {}],
]) {
  test(method + " " + path + " rejects a stale base; a reviewed current base succeeds", async t => {
    const root = await mkdtemp(join(tmpdir(), "pwiki-cross-mutation-"));
    const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: join(root, "state"), backgroundEmbeddings: false });
    t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
    const dir = join(root, "project");
    const file = join(dir, "rules.md");
    const target = join(dir, "relocated.md");
    await mkdir(dir); await writeFile(file, original);
    app.service.engine.addSource(dir);
    await app.service.engine.loadSource(dir, { keywordOnly: true });
    const source = app.service.engine.sourceRefs[0].id;
    const base = "http://127.0.0.1:" + app.server.address().port + "/api/v1";
    async function entry() {
      const res = await fetch(base + "/entry?" + new URLSearchParams({ source, path: "rules.md" }));
      return (await res.json()).value;
    }
    async function mutate(expectedContentHash) {
      const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source, relPath: "rules.md", ...data, expectedContentHash }) });
      return { status: res.status, body: await res.json() };
    }
    const opened = await entry();
    assert.match(opened.contentHash, /^[0-9a-f]{64}$/);
    await writeFile(file, newer); // External edit has not touched Pwiki's index.
    const stale = await mutate(opened.contentHash);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "ENTRY_CHANGED");
    assert.equal(await readFile(file, "utf8"), newer);
    await assert.rejects(stat(target), { code: "ENOENT" });
    assert.equal((await mutate("invalid-version")).status, 400);
    const fresh = await entry();
    assert.notEqual(fresh.contentHash, opened.contentHash);
    assert.equal((await mutate(fresh.contentHash)).status, 200);
    if (method === "DELETE") await assert.rejects(stat(file), { code: "ENOENT" });
    else if (path.endsWith("/move")) {
      assert.equal(await readFile(target, "utf8"), newer);
      await assert.rejects(stat(file), { code: "ENOENT" });
    } else {
      assert.match(await readFile(file, "utf8"), /title: Replaced title/);
      assert.match(await readFile(file, "utf8"), /32 MiB/);
    }
  });
}

test("Web and real stdio MCP compete on one base without a lost write", async t => {
  const root = await mkdtemp(join(tmpdir(), "pwiki-cross-protocol-"));
  const home = join(root, "state");
  const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: home, backgroundEmbeddings: false });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const dir = join(root, "project");
  const file = join(dir, "rules.md");
  const target = join(dir, "relocated.md");
  await mkdir(dir); await writeFile(file, original);
  app.service.engine.addSource(dir);
  await app.service.engine.loadSource(dir, { keywordOnly: true });
  const source = app.service.engine.sourceRefs[0].id;
  const base = "http://127.0.0.1:" + app.server.address().port + "/api/v1";
  const client = new Client({ name: "cross-check", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url))],
    env: { PWIKI_TRUSTED_OPERATOR_WRITE:"1", WIKI_HOME: home },
    stderr: "pipe",
  });
  transport.stderr.on("data", () => {});
  try {
    await client.connect(transport);
    const entry = await client.callTool({ name: "wiki_read_entry", arguments: { source, path: "rules.md" } });
    assert(!entry.isError);
    const { revision } = entry.structuredContent;
    const webRead = await fetch(base + "/entry?" + new URLSearchParams({ source, path: "rules.md" }));
    assert.equal((await webRead.json()).value.contentHash, revision);
    const created = "created-once.md";
    const [mcpCreate, webCreate] = await Promise.all([
      client.callTool({ name: "wiki_create_entry", arguments: { source, path: created, title: "MCP first", content: "Created via MCP" } }),
      fetch(base + "/entries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        source, relPath: created, title: "Web first", content: "Created via Web",
      }) }),
    ]);
    assert.equal(Number(!mcpCreate.isError) + Number(webCreate.ok), 1);
    const createdBody = await readFile(join(dir, created), "utf8");
    assert.match(createdBody, mcpCreate.isError ? /Created via Web/ : /Created via MCP/);
    if (mcpCreate.isError) assert.equal(mcpCreate.structuredContent.code, "ALREADY_EXISTS");
    else assert.equal(webCreate.status, 409);
    app.service.engine.remember({ key: "threshold", decision: "Keep the approved threshold.",
      citation: { sourceId: source, path: "rules.md", startLine: 3, endLine: 3, contentHash: revision } });
    const [mcp, web] = await Promise.all([
      client.callTool({ name: "wiki_modify_entry", arguments: { source, path: "rules.md", content: newer, previousRevision: revision } }),
      fetch(base + "/entry/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        source, relPath: "rules.md", newRelPath: "relocated.md", expectedContentHash: revision,
      }) }),
    ]);
    assert.equal(Number(!mcp.isError) + Number(web.ok), 1, "one, and only one, writer may win");
    const consoleResult = await (await fetch(base + "/console?" + new URLSearchParams({ sourceId: source }))).json();
    const [decision] = consoleResult.value.review.decisions;
    assert.equal(decision.citation.contentHash, revision, "the historical reference is never retargeted");
    assert(!("decision" in decision));
    assert(!("evidence" in decision));
    if (mcp.isError) {
      assert.equal(await readFile(target, "utf8"), original);
      await assert.rejects(stat(file), { code: "ENOENT" });
      assert.equal(decision.state, "unavailable");
    } else {
      assert.equal(web.status, 409);
      assert.equal(await readFile(file, "utf8"), newer);
      await assert.rejects(stat(target), { code: "ENOENT" });
      assert.equal(decision.state, "review");
    }
  } finally { await client.close(); }
});
