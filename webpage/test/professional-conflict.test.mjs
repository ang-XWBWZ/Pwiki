import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { markdownHash } from "../../core/dist/index.js";
import { startPwikiWebpage } from "../dist/server.js";

const relPath = "design/offline-sync.md";
const key = "SYNC-ADR-014";
const rule = "A write with a stale If-Match must fail with 412 Precondition Failed.";
const accepted = [
  "# Offline sync HTTP contract",
  "",
  "## Preconditions",
  rule,
  "The server compares the precondition at the point of the write.",
  "",
  "## Telemetry",
  "Count accepted and rejected writes separately.",
  "",
].join("\n");
const historicalDecision = "Use 412 as the stale-edit signal; retain the work-in-progress draft for manual reconciliation.";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pwiki-professional-conflict-"));
  const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: join(root, "state"), backgroundEmbeddings: false });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const engine = app.service.engine;
  const base = "http://127.0.0.1:" + app.server.address().port;
  const api = async (route, query = {}, init) => {
    const response = await fetch(`${base}/api/v1/${route}?${new URLSearchParams(query)}`, init);
    return { response, payload: await response.json() };
  };
  const add = async (name, contents, decision = historicalDecision) => {
    const path = join(root, name);
    const file = join(path, relPath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
    engine.addSource(path);
    await engine.loadSource(path, { keywordOnly: true });
    const { id } = engine.sourceRefs.find(ref => ref.path === path);
    const citation = { sourceId: id, path: relPath, startLine: 4, endLine: 4, contentHash: markdownHash(contents) };
    assert.equal(engine.remember({ key, citation, decision }).saved, true);
    return { id, file, path, citation };
  };
  const readConsole = async (sourceId) => {
    const { response, payload } = await api("console", sourceId ? { sourceId } : {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(payload.ok, true);
    return payload.value;
  };
  const readEntry = (source) => api("entry", { source, path: relPath });
  const save = (source, content, extra = {}) => api("entry", {}, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, relPath, content, ...extra }),
  });
  return { add, readConsole, readEntry, save };
}

function checked(view, source, expectedRule, expectedDecision) {
  assert.equal(view.workspace.selectedSourceId, source.id);
  assert.equal(view.review.state, "ready");
  assert.equal(view.review.decisions.length, 1);
  const decision = view.review.decisions[0];
  assert.equal(decision.key, key);
  assert.equal(decision.state, "unchanged");
  assert.equal(decision.decision, expectedDecision);
  assert.deepEqual(decision.evidence, { excerpt: expectedRule, truncated: false });
  const { sourceId: _sourceId, ...scopeFreeCitation } = source.citation;
  assert.deepEqual(decision.citation, scopeFreeCitation);
}

function withheld(view, source, state) {
  assert.equal(view.workspace.selectedSourceId, source.id);
  assert.equal(view.review.state, "ready");
  assert.equal(view.review.decisions.length, 1);
  const decision = view.review.decisions[0];
  assert.equal(decision.key, key);
  assert.equal(decision.state, state);
  assert.equal(decision.citation.path, relPath);
  assert.equal(decision.citation.contentHash, source.citation.contentHash);
  assert(!Object.hasOwn(decision, "decision"));
  assert(!Object.hasOwn(decision, "evidence"));
}

test("a real Web console keeps ADR evidence pinned through unrelated edits, duplicate wording, and moves", async t => {
  const { add, readConsole } = await fixture(t);
  const policy = await add("policy", accepted);
  const runbookRule = "A write with a stale If-Match must be reported as 409 Conflict by the legacy adapter.";
  const runbook = await add("legacy-runbook", accepted.replace(rule, runbookRule), "Legacy adapter migration is tracked separately.");

  const unknown = await readConsole();
  assert.equal(unknown.review.state, "choose_source");
  assert.deepEqual(unknown.review.decisions, []);
  checked(await readConsole(policy.id), policy, rule, historicalDecision);
  checked(await readConsole(runbook.id), runbook, runbookRule, "Legacy adapter migration is tracked separately.");

  // Device A changes only telemetry. The precise lines are byte-identical, but
  // the stored evidence is pinned to the prior full document revision.
  const telemetryEdit = accepted.replace("Count accepted and rejected writes separately.", "Emit a separate stale-draft counter per client release.");
  await writeFile(policy.file, telemetryEdit);
  assert.equal(telemetryEdit.split("\n")[3], rule);
  withheld(await readConsole(policy.id), policy, "review");

  // Device B records the old rule twice as historical material while proposing
  // an incompatible current rule. A text-anchor heuristic would mislocate it.
  const rewritten = telemetryEdit.replace(rule, "Rejected stale writes must be reviewed before a new save attempt.")
    + `\n## Superseded wording\n${rule}\n\n## Test fixtures\n${rule}\n`;
  await writeFile(policy.file, rewritten);
  assert.equal(rewritten.split(rule).length - 1, 2);
  withheld(await readConsole(policy.id), policy, "review");

  // Same bytes at a new exact location must neither remap nor fall back to a
  // different project with an identically named path and decision key.
  await writeFile(policy.file, accepted);
  checked(await readConsole(policy.id), policy, rule, historicalDecision);
  const moved = join(policy.path, "design", "http-preconditions.md");
  await rename(policy.file, moved);
  assert.equal(markdownHash(await readFile(moved, "utf8")), policy.citation.contentHash);
  withheld(await readConsole(policy.id), policy, "unavailable");
  checked(await readConsole(runbook.id), runbook, runbookRule, "Legacy adapter migration is tracked separately.");
  await rm(moved);
  withheld(await readConsole(policy.id), policy, "unavailable");
});

test("versioned Web writes reject stale and missing bases before replacing any Markdown", async t => {
  const { add, readEntry, save } = await fixture(t);
  const source = await add("policy", accepted);
  const left = await readEntry(source.id);
  const right = await readEntry(source.id);
  assert.equal(left.payload.value.content, accepted);
  assert.equal(right.payload.value.content, accepted);
  const leftBase = left.payload.value.contentHash;
  const rightBase = right.payload.value.contentHash;
  assert.match(leftBase, /^[a-f0-9]{64}$/);
  assert.equal(leftBase, rightBase);
  const textA = left.payload.value.content.replace(rule, "The server reports rejected stale edits with 412 and a retry hint.");
  const textB = right.payload.value.content + "\n## Deployment\nThe replica gateway is private.\n";
  const written = await save(source.id, textA, { expectedContentHash: leftBase });
  assert.equal(written.response.status, 200);
  assert.notEqual(written.payload.value.contentHash, leftBase);
  const stale = await save(source.id, textB, { expectedContentHash: rightBase });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.payload.error.code, "ENTRY_CHANGED");
  assert.equal(await readFile(source.file, "utf8"), textA, "the first accepted draft remains on disk");

  // External writers do not refresh Pwiki's index. The check must use disk,
  // not the previously accepted version from the index or entry cache.
  const external = textA + "\n## Operations\nUse the VPN-only URL.\n";
  await writeFile(source.file, external);
  const fromCache = await save(source.id, textB, { expectedContentHash: written.payload.value.contentHash });
  assert.equal(fromCache.response.status, 409);
  assert.equal(fromCache.payload.error.code, "ENTRY_CHANGED");
  assert.equal(await readFile(source.file, "utf8"), external);

  const live = await readEntry(source.id);
  const expectedContentHash = live.payload.value.contentHash;
  const attempts = await Promise.all([textA, textB].map(text => save(source.id, text, { expectedContentHash })));
  assert.deepEqual(attempts.map(result => result.response.status).sort(), [200, 409]);
  const committed = attempts.findIndex(result => result.response.status === 200);
  assert.equal(await readFile(source.file, "utf8"), [textA, textB][committed]);
  assert.equal(attempts[1 - committed].payload.error.code, "ENTRY_CHANGED");

  // Calls made without a base hash still use the existing unversioned API.
  const legacy = await save(source.id, textB);
  assert.equal(legacy.response.status, 200);
  assert.equal(await readFile(source.file, "utf8"), textB);
  await rm(source.file);
  const missing = await save(source.id, textA, { expectedContentHash: legacy.payload.value.contentHash });
  assert.equal(missing.response.status, 409);
  assert.equal(missing.payload.error.code, "ENTRY_CHANGED");
  await assert.rejects(readFile(source.file, "utf8"), { code: "ENOENT" });
});
