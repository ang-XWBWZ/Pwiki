import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { markdownHash } from "../../core/dist/index.js";
import { startPwikiWebpage } from "../dist/server.js";

test("local console isolates projects and never serves stale evidence as current", async t => {
  const root = await mkdtemp(join(tmpdir(), "pwiki-console-test-"));
  const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: join(root, "state"), backgroundEmbeddings: false, corsOrigin: "*" });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const engine = app.service.engine;
  const port = app.server.address().port;
  const base = "http://127.0.0.1:" + port;
  const load = async (sourceId, method = "GET") => {
    const suffix = sourceId ? "?sourceId=" + encodeURIComponent(sourceId) : "";
    const r = await fetch(base + "/api/v1/console" + suffix, { method });
    assert.equal(r.headers.get("cache-control"), "no-store");
    return { status: r.status, ...(await r.json()) };
  };
  const first = await load();
  assert.equal(first.value.review.state, "empty");
  assert.equal(first.value.sync.state, "not_supported");
  assert.equal(first.value.remoteMcp.state, "not_checked");
  const projects = [];
  for (const item of ["项目甲", "项目乙"]) {
    const path = join(root, item);
    const file = join(path, "guide.md");
    await mkdir(path);
    const doc = "# " + item + "\n\n" + item + " Evidence\n";
    await writeFile(file, doc);
    engine.addSource(path);
    await engine.loadSource(path, { keywordOnly: true });
    const { id } = engine.sourceRefs.find(ref => ref.path === path);
    await engine.checkpoint({ taskId: "same-task", id: "start", title: item + " Task", author: "test", authorization: "user", next: "Review the source." }, id);
    engine.remember({ key: "same-key", decision: item + " Decision",
      citation: { sourceId: id, path: "guide.md", startLine: 3, endLine: 3, contentHash: markdownHash(doc) } });
    projects.push({ id, item, path, file, doc });
    if (projects.length === 1) assert.equal((await load()).value.workspace.selectedSourceId, id);
  }
  const without = await load();
  assert.equal(without.value.review.state, "choose_source");
  assert.deepEqual(without.value.review.tasks, []);
  assert.deepEqual(without.value.review.decisions, []);
  const [a, b] = projects;
  const exact = (await load(a.id)).value;
  assert.deepEqual(exact.review.tasks.map(item => item.title), ["项目甲 Task"]);
  assert.equal(exact.review.decisions[0].decision, "项目甲 Decision");
  assert.equal(exact.review.decisions[0].evidence.excerpt, "项目甲 Evidence");
  assert.equal(exact.review.decisions[0].citation.path, "guide.md");
  assert(!JSON.stringify(exact).includes(root));
  assert(!JSON.stringify(exact).includes("项目乙"));
  assert.equal((await load(b.id)).value.review.decisions[0].evidence.excerpt, "项目乙 Evidence");
  assert.equal((await load(a.path)).value.review.state, "unavailable");
  assert.equal((await load("unknown")).value.review.state, "unavailable");
  assert.equal((await load(a.id, "POST")).status, 404);
  const badHost = await new Promise((resolve, reject) => {
    const req = request(base + "/api/v1/console", { headers: { Host: "untrusted.example" } },
      res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject).end();
  });
  assert.equal(badHost, 404);
  const requestConsole = headers => fetch(base + "/api/v1/console", { headers });
  assert.equal((await requestConsole({ "X-Forwarded-For": "192.0.2.1" })).status, 404);
  assert.equal((await requestConsole({ Origin: "https://example.test" })).status, 404);
  const sameOrigin = await requestConsole({ Origin: base });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get("access-control-allow-origin"), null);
  const badSource = await fetch(base + "/api/v1/search?" + new URLSearchParams({ sourceId: a.item, q: "Evidence" }));
  assert.equal(badSource.status, 404);

  // Simulate an edit after the decision check, just before the evidence response rereads.
  const readEntry = engine.readEntry.bind(engine);
  engine.readEntry = (...args) => ({ ...readEntry(...args), content: a.doc + "Edited in gap\n" });
  const raced = (await load(a.id)).value.review.decisions[0];
  assert.equal(raced.state, "review");
  assert(!("decision" in raced));
  assert(!("evidence" in raced));
  engine.readEntry = readEntry;
  await writeFile(a.file, a.doc + "external edit\n");
  const changed = (await load(a.id)).value.review.decisions[0];
  assert.equal(changed.state, "review");
  assert(!("decision" in changed));
  assert(!("evidence" in changed));
  const search = await (await fetch(base + "/api/v1/search?" +
    new URLSearchParams({ sourceId: a.id, mode: "keyword", q: "Evidence" }))).json();
  assert.deepEqual(search.value.results, []);
  assert.deepEqual(search.value.refresh, [{ sourceId: a.id, path: "guide.md" }]);
  await rm(a.file);
  const missing = (await load(a.id)).value.review.decisions[0];
  assert.equal(missing.state, "unavailable");
  assert(!("decision" in missing));
  assert(!("evidence" in missing));
  await rename(a.path, a.path + "-moved");
  assert.equal((await load(a.id)).value.review.state, "unavailable");
  assert.equal((await load(b.id)).value.review.decisions[0].state, "unchanged");
});
