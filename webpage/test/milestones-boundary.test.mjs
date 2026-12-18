import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startPwikiApi } from "../../api/dist/server.js";
import { toolsFor } from "../../mcp/remote/project.mjs";
import { createPwikiWebpageServer, startPwikiWebpage } from "../dist/server.js";

test("L1 HTTP milestones are explicit loopback workbench JSON operations, not standalone API routes", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pwiki-milestone-boundary-"));
  const home = join(temp, "state"), source = join(temp, "fixtures");
  const apps = [];
  const options = { basePath: home, host: "127.0.0.1", port: 0, backgroundEmbeddings: false, corsOrigin: "*" };
  const origin = app => `http://127.0.0.1:${app.server.address().port}`;
  const url = (app, route) => `${origin(app)}/api/v1/${route}`;
  const post = (app, route, body, headers = {}) => fetch(url(app, route), {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  try {
    await mkdir(source);
    await writeFile(join(source, "fixture.md"), "# Boundary test\n");
    const web = await startPwikiWebpage(options);
    apps.push(web);
    const created = await post(web, "sources", { path: source });
    assert.equal(created.status, 200);
    const sourceId = (await created.json()).value.source.id;
    const list = { op: "list", sourceId };
    const save = {
      op: "save", sourceId, id: "fixture", expectedVersion: 0, requestId: "fixture-save",
      title: "Boundary test", items: [],
    };

    const api = await startPwikiApi({ ...options, localConsole: true, localMilestones: true });
    apps.push(api);
    assert.equal((await post(api, "milestones", list)).status, 404);
    assert.equal((await post(api, "milestones", save)).status, 404);
    assert.equal((await fetch(url(api, `console?sourceId=${encodeURIComponent(sourceId)}`))).status, 200,
      "the pre-existing local console opt-in remains available");

    const publicListener = createPwikiWebpageServer({ ...options, host: "0.0.0.0", localMilestones: true });
    apps.push(publicListener);
    // Verify the route decision for a public configuration without actually
    // exposing even the test fixture outside loopback.
    publicListener.server.listen(0, "127.0.0.1");
    await once(publicListener.server, "listening");
    assert.equal((await post(publicListener, "milestones", list)).status, 404,
      "a non-loopback configuration rejects the route even for a loopback client");

    assert.equal((await fetch(url(web, "milestones"))).status, 405);
    assert.equal((await post(web, "milestones", save, { "Content-Type": "text/plain" })).status, 415);
    for (const headers of [
      { Origin: "https://different.example" },
      { "Sec-Fetch-Site": "cross-site" },
      { Forwarded: "host=different.example" },
      { "X-Forwarded-Host": "different.example" },
    ]) {
      const response = await post(web, "milestones", save, headers);
      assert.equal(response.status, 404, JSON.stringify(headers));
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), null, JSON.stringify(headers));
    }
    const sameOrigin = await post(web, "milestones", list, { Origin: origin(web) });
    assert.equal(sameOrigin.status, 200);
    assert.equal(sameOrigin.headers.get("Cache-Control"), "no-store");
    assert.equal(sameOrigin.headers.get("Access-Control-Allow-Origin"), null);
    assert.deepEqual((await sameOrigin.json()).value.items, [], "blocked HTTP requests wrote nothing");
    assert.equal((await post(web, "milestones", save)).status, 200);
  } finally {
    for (const app of apps.reverse()) await app.close().catch(() => undefined);
    await rm(temp, { recursive: true, force: true });
  }
});

test("L1 authenticated remote MCP reader and writer tool sets do not expose local milestones", async () => {
  for (const canWrite of [false, true]) {
    let backendCalls = 0;
    const project = {
      sourceId: "synthetic-source",
      run: async () => {
        backendCalls++;
        throw new Error("Unexpected backend invocation");
      },
    };
    const server = toolsFor(project, { projectId: "fixture", author: "tester", canWrite });
    const client = new Client({ name: "milestone-boundary", version: "1" });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const names = (await client.listTools()).tools.map(tool => tool.name);
      assert(names.includes("wiki_context"));
      assert.equal(names.includes("wiki_checkpoint"), canWrite);
      for (const name of ["wiki_milestone", "wiki_milestone_write"]) {
        assert(!names.includes(name), `Unexpected remote discovery of ${name}`);
        const result = await client.callTool({ name, arguments: { op: "list", sourceId: project.sourceId } });
        assert.equal(result.isError, true, `Remote direct calls must reject ${name}`);
      }
      assert.equal(backendCalls, 0, "unknown local tools must not be forwarded to the worker");
    } finally {
      await client.close();
      await server.close();
    }
  }
});
