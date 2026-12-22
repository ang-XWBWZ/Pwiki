import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Database from "better-sqlite3";
import { startPwikiWebpage } from "../dist/server.js";

// Each test owns its project and workspace. No seeded home or global daemon.
async function setup(t, files = {}) {
  const root = await mkdtemp(join(tmpdir(), "pwiki-crossreview-fs-"));
  const home = join(root, "state"), dir = join(root, "manual");
  const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: home, backgroundEmbeddings: false });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(dir);
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
  app.service.engine.addSource(dir);
  await app.service.engine.loadSource(dir, { keywordOnly: true });
  const source = app.service.engine.sourceRefs[0].id;
  const url = "http://127.0.0.1:" + app.server.address().port + "/api/v1";
  async function call(method, route, fields) {
    const get = method === "GET";
    const res = await fetch(url + route + (get ? "?" + new URLSearchParams({ source, ...fields }) : ""), {
      method, ...(get ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source, ...fields }) })
    });
    return { status: res.status, ...await res.json() };
  }
  return { home, app, dir, call, source };
}

test("renaming a Windows Markdown note changes only its frontmatter title", async t => {
  const before = "---\r\ntitle: Cold room limits\r\ntags: [audit, sensor]\r\nreviewer: supervisor\r\n---\r\n\r\nProcedure text.\r\n";
  const { app, dir, call } = await setup(t, { "limits.md": before });
  const opened = await call("GET", "/entry", { path: "limits.md" });
  assert.equal(opened.status, 200);
  const renamed = await call("PATCH", "/entry/title", { relPath: "limits.md", title: "Cold room alarm limits", expectedContentHash: opened.value.contentHash });
  assert.equal(renamed.status, 200);
  assert.equal(await readFile(join(dir, "limits.md"), "utf8"), before.replace("title: Cold room limits", "title: Cold room alarm limits"));
  assert.deepEqual(renamed.value.tags, ["audit", "sensor"]);
  await app.service.engine.loadSource(dir, { keywordOnly: true });
  const reopened = await call("GET", "/entry", { path: "limits.md" });
  assert.equal(reopened.value.title, "Cold room alarm limits");
  assert.deepEqual(reopened.value.tags, ["audit", "sensor"]);
  assert.equal(reopened.value.contentHash, renamed.value.contentHash);
});

test("renaming a reference to the literal RegExp token $& does not expand it", async t => {
  const before = "---\ntitle: Glossary\ntags: [regex]\n---\n\nProfessional reference.\n";
  const { dir, call } = await setup(t, { "regex.md": before });
  const opened = await call("GET", "/entry", { path: "regex.md" });
  const title = "RegExp replacement token $&";
  const renamed = await call("PATCH", "/entry/title", { relPath: "regex.md", title, expectedContentHash: opened.value.contentHash });
  assert.equal(renamed.status, 200);
  assert.equal(await readFile(join(dir, "regex.md"), "utf8"), before.replace("Glossary", () => title));
});

test("move to an existing file reports a destination conflict without changing either note", async t => {
  const first = "# SOP\n\nCurrent revision.\n", other = "# SOP\n\nDraft revision.\n";
  const { call, dir } = await setup(t, { "approved.md": first, "draft.md": other });
  const opened = await call("GET", "/entry", { path: "approved.md" });
  const res = await call("POST", "/entry/move", { relPath: "approved.md", newRelPath: "./draft", expectedContentHash: opened.value.contentHash });
  assert.equal(await readFile(join(dir, "approved.md"), "utf8"), first);
  assert.equal(await readFile(join(dir, "draft.md"), "utf8"), other);
  assert.equal(res.status, 409);
  assert.equal(res.error.code, "ENTRY_EXISTS");
});

test("a Web create waits for the same workspace write lock as other clients", async t => {
  const { app, call, dir, home } = await setup(t);
  const db = new Database(join(home, "workspace-lock.sqlite3"), { timeout: 0 });
  db.exec("BEGIN IMMEDIATE");
  // Observe the real service dispatch (do not monkeypatch the filesystem, SQLite, or call outcome).
  // The SQL retry yields to this fixture. A competing create then owns the path before release.
  const realCreate = app.service.createEntry.bind(app.service);
  const entered = new Promise(resolve => {
    app.service.createEntry = request => {
      const response = realCreate(request);
      resolve();
      return response;
    };
  });
  let pending, prematureFile, holderResult;
  try {
    pending = call("POST", "/entries", { relPath: "new.md", title: "New", content: "draft" });
    await entered;
    prematureFile = existsSync(join(dir, "new.md"));
    holderResult = await app.service.engine.createEntry(dir, "new.md", "Holder", [], "approved by the lock holder");
  } finally {
    db.close();
  }
  const response = await pending;
  assert.equal(prematureFile, false, "create wrote through another writer's lock");
  assert.equal(holderResult, "new.md");
  assert.equal(response.status, 409);
  assert.equal(response.error.code, "ENTRY_EXISTS");
  assert.match(await readFile(join(dir, "new.md"), "utf8"), /approved by the lock holder/);
});

test("Web and a real stdio MCP process see one winner for aliases of the same new file", async t => {
  const { home, source, dir, call } = await setup(t);
  const client = new Client({ name: "filesystem-qa", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url))],
    env: { PWIKI_TRUSTED_OPERATOR_WRITE:"1", WIKI_HOME: home }, stderr: "pipe",
  });
  transport.stderr.on("data", () => {});
  try {
    await client.connect(transport);
    const [mcp, web] = await Promise.all([
      client.callTool({ name: "wiki_create_entry", arguments: {
        source, path: "./lab/hold.MD", title: "MCP SOP", content: "MCP_DRAFT_ONLY" } }),
      call("POST", "/entries", { relPath: "lab/hold", title: "Web SOP", content: "WEB_DRAFT_ONLY" }),
    ]);
    const mcpWon = !mcp.isError;
    assert.equal(Number(mcpWon) + Number(web.status === 200), 1);
    if (mcpWon) {
      assert.equal(web.status, 409);
      assert.equal(web.error.code, "ENTRY_EXISTS");
    } else {
      assert.match(JSON.stringify(mcp), /ALREADY_EXISTS/);
    }
    const actual = await readFile(join(dir, "lab", "hold.md"), "utf8");
    assert.ok(actual.includes(mcpWon ? "MCP_DRAFT_ONLY" : "WEB_DRAFT_ONLY"));
    assert.ok(!actual.includes(mcpWon ? "WEB_DRAFT_ONLY" : "MCP_DRAFT_ONLY"));
    const entry = await call("GET", "/entry", { path: "lab/hold.md" });
    const verified = await client.callTool({ name: "wiki_read_entry", arguments: { source, path: "lab/hold.md" } });
    assert.equal(entry.value.content, actual);
    assert.equal(verified.structuredContent.revision, entry.value.contentHash);
  } finally { await client.close(); }
});
