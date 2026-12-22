import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, chownSync, linkSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { canonicalRepositoryPath, ownsProjectPath, selectProject } from "../dist/repository-map.js";

const server = fileURLToPath(new URL("../dist/index.js", import.meta.url));

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "pwiki-project-map-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const source = { id: "source-test", name: "example", path: join(temp, "vault") };
  const create = (p, bytes = "# Project\n\nBODY_PRIVATE_MARKER\n") => {
    const full = join(source.path, p);
    mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, bytes);
  };
  create("work/alpha/从这里开始.md", "# Project\n\nBODY_PRIVATE_MARKER\n\nHydraulic pressure must be verified.\n");
  create("work/alpha/topic.md", "# Local topic\n\nPump calibration requires documented checks.\n");
  create("work/alpha/nested/entry.md", "# Nested project\n\nCryogenic inventory.\n");
  create("work/beta/entry.md");
  create("public/entry.md");
  const rows = [
    ["alpha", "work/alpha", "work/alpha/从这里开始.md"],
    ["nested", "work/alpha/nested", "work/alpha/nested/entry.md"],
    ["beta", "work/beta", "work/beta/entry.md"],
    ["public", "public", "public/entry.md"],
  ].map(([id, root, entry]) => ({ id, root, entry, sourceId: source.id }));
  return { source, rows, create, env: { PWIKI_TRUSTED_OPERATOR_WRITE:"1", WIKI_HOME: join(temp, "state"), WIKI_MODELS_DIR: join(temp, "models"), WIKI_SOURCE: "" } };
}

test("map is a metadata-only routing declaration with explicit selection and nested ownership", t => {
  const { source, rows } = fixture(t);
  const raw = JSON.stringify(rows);
  assert.equal(selectProject(undefined, undefined, raw).state, "choose_source");
  assert.equal(selectProject({ ...source, id: "unknown" }, undefined, raw).state, "unbound");
  assert.equal(selectProject(source, "missing", raw).state, "unknown_project");
  assert.deepEqual(selectProject(source, undefined, raw), { state: "choose_project", projects: rows });
  const route = selectProject(source, "alpha", raw);
  assert.equal(route.state, "selected");
  assert.equal(route.nextCall.arguments.path, "work/alpha/从这里开始.md");
  assert.deepEqual(route.excludedRoots, ["work/alpha/nested"]);
  assert(ownsProjectPath(route.project, route.excludedRoots, "work/alpha/new.md"));
  for (const p of ["work/alpha/../beta/x.md", "work/alpha/nested/x.md", "work/alphabeta/x.md", "/work/alpha/x.md", "work\\alpha\\x.md", "public/x.md", ""]) {
    assert(!ownsProjectPath(route.project, route.excludedRoots, p), p);
  }
  assert.equal(selectProject(source, undefined, JSON.stringify([rows[0]])).state, "choose_project");
});

test("invalid declarations fail closed without guessing or echoing map details", t => {
  const { source, rows } = fixture(t);
  for (const bad of [
    "{}", "bad", "null", JSON.stringify(Array(129).fill(rows[0])),
    JSON.stringify([...rows, rows[0]]),
    JSON.stringify([...rows, { ...rows[0], id: "alias" }]),
    JSON.stringify([{ ...rows[0], root: "../work", entry: "../work/entry.md" }]),
    JSON.stringify([{ ...rows[0], entry: rows[2].entry }, rows[2]]),
    JSON.stringify([{ ...rows[0], entry: rows[1].entry }, rows[1]]),
    JSON.stringify([{ ...rows[0], grant: "never authorize" }]),
    JSON.stringify([{ ...rows[0], root: "", entry: rows[0].entry }, rows[1]]).replace("work/alpha/从这里开始.md", "work/alpha/nested/entry.md"),
  ]) assert.deepEqual(selectProject(source, "alpha", bad), { state: "invalid_map" });
  for (const p of ["", ".", "..", "a//b", "a/../b", "C:/x", "file\u0000.md", "foo. /bar"]) {
    assert.equal(canonicalRepositoryPath(p), false);
  }
});

test("missing pages, directories as pages, and symlink aliases are not valid mapped entries", t => {
  const { source, rows, create } = fixture(t);
  const alpha = rows[0];
  const check = entry => assert.equal(selectProject(source, "alpha", JSON.stringify([{ ...alpha, entry }])).state, "unavailable");
  check("work/alpha/nonexistent.md");
  mkdirSync(join(source.path, "work/alpha/folder.md"));
  check("work/alpha/folder.md");
  if (process.platform !== "win32") {
    symlinkSync(join(source.path, rows[2].entry), join(source.path, "work/alpha/alias.md"));
    check("work/alpha/alias.md");
    symlinkSync(join(source.path, "work/beta"), join(source.path, "work/alpha/aliasdir"), "dir");
    check("work/alpha/aliasdir/entry.md");
  }
  create("top.md");
  const whole = selectProject(source, "whole", JSON.stringify([{ ...alpha, id: "whole", root: "", entry: "top.md" }, ...rows]));
  assert.equal(whole.state, "selected");
  assert(!ownsProjectPath(whole.project, whole.excludedRoots, rows[2].entry));
});

test("persistent map is bounded owner-private host state; env overrides without fallback", t => {
  const { source, rows, env } = fixture(t);
  const home = env.WIKI_HOME;
  mkdirSync(home, { mode: 0o700 });
  const file = join(home, "projects.json");
  const raw = JSON.stringify(rows);
  const previous = process.env.PWIKI_PROJECT_MAP;
  delete process.env.PWIKI_PROJECT_MAP;
  t.after(() => { if (previous !== undefined) process.env.PWIKI_PROJECT_MAP = previous; else delete process.env.PWIKI_PROJECT_MAP; });
  const select = value => selectProject(source, "alpha", value, home);
  assert.equal(select(undefined).state, "unbound");
  if (process.platform === "win32" || !process.geteuid) {
    writeFileSync(file, raw);
    assert.equal(select(undefined).state, "invalid_map");
    assert.equal(select(raw).state, "selected");
    return;
  }
  const set = bytes => { rmSync(file, { force: true, recursive: true }); writeFileSync(file, bytes, { mode: 0o600 }); };
  set(raw);
  assert.equal(select(undefined).state, "selected");
  assert.equal(select("").state, "invalid_map");
  assert.equal(select("not JSON").state, "invalid_map");
  for (const bad of [Buffer.from([0xff]), "{}", "unbound", "invalid_map", " ".repeat(65537)]) {
    set(bad); assert.equal(select(undefined).state, "invalid_map");
  }
  set(raw);
  chmodSync(file, 0o644);
  assert.equal(select(undefined).state, "invalid_map");
  chmodSync(file, 0o400);
  assert.equal(select(undefined).state, "selected");
  chmodSync(file, 0o600);
  chmodSync(home, 0o777);
  assert.equal(select(undefined).state, "invalid_map");
  chmodSync(home, 0o700);
  if (process.geteuid() === 0) {
    chownSync(file, 65534, 65534);
    assert.equal(select(undefined).state, "invalid_map");
    chownSync(file, 0, 0);
  }
  const linked = join(home, "linked.json");
  linkSync(file, linked);
  assert.equal(select(undefined).state, "invalid_map");
  rmSync(file);
  symlinkSync(linked, file);
  assert.equal(select(undefined).state, "invalid_map");
  set(raw);
  assert.equal(select(undefined).state, "selected");
  const alias = join(dirname(home), "aliased-home");
  symlinkSync(home, alias, "dir");
  assert.equal(selectProject(source, "alpha", undefined, alias).state, "invalid_map");
  const parent = dirname(home);
  const aliasAncestor = join(parent, "alias-ancestor");
  symlinkSync(parent, aliasAncestor, "dir");
  assert.equal(selectProject(source, "alpha", undefined, join(aliasAncestor, "state")).state, "invalid_map");
});

async function connect(env, run) {
  const client = new Client({ name: "project-map-test", version: "1" });
  // POSIX pipe wrapper also works in restricted execution environments.
  const launch = process.platform === "win32"
    ? { command: process.execPath, args: [server] }
    : { command: "/bin/sh", args: ["-c", 'cat | "$@" | cat', "_", process.execPath, server] };
  const transport = new StdioClientTransport({ ...launch, env, stderr: "pipe" });
  await client.connect(transport);
  const call = async (name, args = {}, error = false) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), error, JSON.stringify(result.content));
    return result.structuredContent;
  };
  try { await run(call); } finally { await client.close(); }
}

test("real stdio status discovers mapped projects without reading bodies or writing originals", async t => {
  const { source, rows, create, env } = fixture(t);
  let sourceId;
  await connect(env, async call => {
    const loaded = await call("wiki_load", { path: source.path });
    sourceId = loaded.sourceId;
    assert.equal((await call("wiki_status", { discoverProjects: true })).repository.state, "unbound");
  });
  const map = rows.map(row => ({ ...row, sourceId }));
  // Mapped path not loaded into the index yet.
  create("work/alpha/other.md");
  map.push({ sourceId, id: "late", root: "late", entry: "late/entry.md" });
  create("late/entry.md");
  const path = join(source.path, rows[0].entry);
  const original = readFileSync(path, "utf8");
  await connect({ ...env, PWIKI_PROJECT_MAP: JSON.stringify(map) }, async call => {
    const legacy = await call("wiki_status");
    assert.equal(legacy.sources.length, 1);
    assert(!("repository" in legacy));
    const status = await call("wiki_status", { source: sourceId, discoverProjects: true });
    assert.equal(status.repository.state, "choose_project");
    assert.equal(status.repository.projects.length, 5);
    assert(!JSON.stringify(status.repository).includes("BODY_PRIVATE_MARKER"));
    const routed = await call("wiki_status", { source: sourceId, projectId: "alpha" });
    assert.equal(routed.repository.state, "selected");
    assert.deepEqual(routed.repository.excludedRoots, ["work/alpha/nested"]);
    assert(!JSON.stringify(routed).includes("BODY_PRIVATE_MARKER"));
    const entry = await call(routed.repository.nextCall.name, routed.repository.nextCall.arguments);
    assert.equal(entry.content, original);
    const mapped = await call("wiki_context", { source: sourceId, projectId: "alpha" });
    assert.equal(mapped.scope, "document");
    assert.equal(mapped.path, rows[0].entry);
    assert.equal(mapped.passages[0].citation.path, rows[0].entry);
    assert.equal(mapped.passages[0].citation.contentHash, entry.revision);
    assert.match(mapped.passages[0].text, /BODY_PRIVATE_MARKER/);
    assert.deepEqual(mapped.decisions, []);
    assert(!("tasks" in mapped));
    const searched = await call("wiki_context", { source: sourceId, projectId: "alpha", query: "hydraulic pressure", mode: "keyword" });
    assert.equal(searched.scope, "document");
    assert(searched.passages.length);
    assert(searched.passages.every(p => p.citation.path === rows[0].entry && p.citation.sourceId === sourceId));
    const topic = await call("wiki_context", { projectId: "alpha", pathPrefix: "work/alpha/topic.md", query: "pump calibration", mode: "keyword" });
    assert(topic.passages.length);
    assert(topic.passages.every(p => p.citation.path === "work/alpha/topic.md"));
    const distinctQuery = await call("wiki_context", { projectId: "alpha", query: "cryogenic inventory", mode: "keyword" });
    assert.deepEqual(distinctQuery.passages, []);
    assert.deepEqual(distinctQuery.decisions, []);
    for (const pathPrefix of ["work/alpha", rows[1].entry, rows[2].entry, rows[3].entry, "work/alpha/../beta/entry.md"]) {
      assert.equal((await call("wiki_context", { projectId: "alpha", pathPrefix, query: "BODY_PRIVATE_MARKER" }, true)).code, "PROJECT_PATH_OUTSIDE");
    }
    for (const flags of [{taskId:"old"}, {taskOffset:0}, {includeClosed:false}, {projectOnly:true}] ) {
      assert.equal((await call("wiki_context", { projectId:"alpha", ...flags }, true)).code, "PROJECT_MODE_CONFLICT");
    }
    assert.equal((await call("wiki_context", { projectId: "missing", query: "BODY_PRIVATE_MARKER" }, true)).code, "PROJECT_UNKNOWN_PROJECT");
    writeFileSync(path, original + "\nExternal edit.\n");
    assert.equal((await call("wiki_context", { projectId: "alpha" }, true)).code, "PROJECT_DOCUMENT_CHANGED");
    writeFileSync(path, original);
    assert.equal((await call("wiki_status", { projectId: "missing" })).repository.state, "unknown_project");
    const late = await call("wiki_status", { projectId: "late" });
    assert.equal(late.repository.state, "needs_refresh");
    assert.equal((await call("wiki_status")).sources.length, 1);
    const unrelated = join(dirname(source.path), "other-repository");
    mkdirSync(unrelated);
    writeFileSync(join(unrelated, "entry.md"), "# Unrelated");
    const other = await call("wiki_load", { path: unrelated });
    assert.equal((await call("wiki_status", { projectId: "alpha" })).repository.state, "choose_source");
    assert.equal((await call("wiki_status", { source: other.sourceId, projectId: "alpha" })).repository.state, "unknown_project");
    const chosen = await call("wiki_status", { source: sourceId, projectId: "alpha" });
    assert.equal(chosen.repository.nextCall.arguments.source, sourceId);
  });
  assert.equal(readFileSync(path, "utf8"), original);
});

test("two real stdio processes consume one persistent map without writing it", async t => {
  if (process.platform === "win32" || !process.geteuid) return t.skip("POSIX ownership/mode proof required");
  const { source, rows, env } = fixture(t);
  let sourceId;
  await connect(env, async call => { sourceId = (await call("wiki_load", { path: source.path })).sourceId; });
  const file = join(env.WIKI_HOME, "projects.json");
  const raw = JSON.stringify(rows.map(row => ({ ...row, sourceId })));
  writeFileSync(file, raw, { mode: 0o600 });
  await Promise.all([1, 2].map(() => connect(env, async call => {
    const status = await call("wiki_status", { source: sourceId, projectId: "alpha" });
    assert.equal(status.repository.state, "selected");
    const result = await call("wiki_context", { source: sourceId, projectId: "alpha" });
    assert.equal(result.path, rows[0].entry);
  })));
  await connect({ ...env, PWIKI_PROJECT_MAP: "" }, async call => {
    assert.equal((await call("wiki_status", { projectId: "alpha" })).repository.state, "invalid_map");
  });
  assert.equal(readFileSync(file, "utf8"), raw);
});

test("repository manifest wins, binds to the new source ID after moving, and never falls back when invalid", t => {
  const {source, rows, create, env} = fixture(t);
  const projects = rows.map(({id, root, entry}) => ({id, root, entry}));
  const manifest = join(source.path, "pwiki.projects.json");
  const raw = JSON.stringify(rows);
  create("pwiki.projects.json", JSON.stringify({version:1,projects}));
  const moved = {...source, id:"new-source-at-different-path"};
  const route = selectProject(moved, "alpha", "invalid old override", env.WIKI_HOME);
  assert.equal(route.state, "selected");
  assert.equal(route.nextCall.arguments.source, moved.id);
  for (const invalid of [
    {version:2, projects},
    {version:1, projects:rows},
    {version:1, projects:[{...projects[0], entry:"../outside.md"}]},
    {version:1, projects:[...projects,projects[0]]},
  ]) {
    writeFileSync(manifest,JSON.stringify(invalid));
    assert.equal(selectProject(source, "alpha", raw).state, "invalid_map");
  }
  unlinkManifest();
  if (process.platform !== "win32") {
    symlinkSync(join(source.path, rows[0].entry), manifest);
    assert.equal(selectProject(source,"alpha",raw).state,"invalid_map");
    unlinkManifest();
  }
  assert.equal(selectProject(source,"alpha",raw).state,"selected");
  function unlinkManifest() { rmSync(manifest,{force:true}); }
});
