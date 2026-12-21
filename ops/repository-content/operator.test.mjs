import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, openSync, closeSync, statSync, symlinkSync, linkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WikiEngine, withWorkspaceWrite } from "@llangtop/pwiki-core";
import { preview, applyPrepared } from "../../mcp/operator/workflow.mjs";

const executable = fileURLToPath(new URL("../../mcp/operator/publish.mjs", import.meta.url));
test("local operator: approved preview, CAS, ordinary links and physical boundary", { skip: process.platform !== "linux" }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "pwiki-curate-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "state"), repository = join(dir, "notes");
  const engine = new WikiEngine({ basePath: home });
  mkdirSync(repository);
  assert(engine.addSource(repository));
  const source = engine.sourceRefs[0];
  const seed = (p, content) => {
    mkdirSync(dirname(join(repository,p)),{recursive:true});
    writeFileSync(join(repository,p),content);
  };
  const get = p => readFileSync(join(repository,p),"utf-8");
  const entry = "proj/入口.md", nav = "proj/专题.md", target = "proj/测试 #1(α).md";
  seed(entry, "# 入口\r\n\r\n[检查](专题.md)\r\n");
  seed(nav, "# 检查\r\n\r\n手写内容\r\n");
  seed(target, "# 结果\r\n\r\n旧版本\r\n");
  seed("proj/.hidden/start.md","# nested\n");
  seed("public/index.md","# unrelated\n");
  const map = JSON.stringify([
    {sourceId:source.id,id:"p",root:"proj",entry},
    {sourceId:source.id,id:"nested",root:"proj/.hidden",entry:"proj/.hidden/start.md"},
    {sourceId:source.id,id:"common",root:"public",entry:"public/index.md"},
  ]);
  const env = {...process.env, WIKI_HOME:home};
  delete env.PWIKI_PROJECT_MAP;
  const mapFile = join(home,"projects.json");
  const planFile = join(dir,"plan.json");
  const plan = {sourceId:source.id,projectId:"p",target,hub:nav,label:"结果",after:"# 新的结果\r\n"};
  function run(p,token) {
    writeFileSync(planFile,JSON.stringify(p));
    const stdout = join(dir,"stdout"), stderr = join(dir,"stderr");
    const out = openSync(stdout,"w"), err = openSync(stderr,"w");
    let child;
    try { child=spawnSync(process.execPath,[executable,planFile,...(token ? ["--apply",token]:[])],{env,stdio:["ignore",out,err]}); }
    finally { closeSync(out); closeSync(err); }
    assert.ifError(child.error);
    const result=JSON.parse(readFileSync(stdout,"utf-8"));
    assert.equal(child.status,["preview","reachable"].includes(result.state)?0:1,readFileSync(stderr,"utf-8"));
    return result;
  }

  const oldBody = get(target), oldNav = get(nav);
  chmodSync(join(repository,target),0o640);
  // Persistent registry works with no environment override. Unbound and unsafe
  // maps fail even when the caller attempts an apply; no Markdown changes.
  assert.equal(run({...plan,sourceId:"unregistered"}).state,"unknown_repository");
  assert.equal(run(plan).state,"unbound");
  assert.equal(run(plan,"0".repeat(64)).state,"unbound");
  writeFileSync(mapFile,map,{mode:0o600});
  chmodSync(mapFile,0o666);
  assert.equal(run(plan).state,"invalid_map");
  assert.equal(run(plan,"0".repeat(64)).state,"invalid_map");
  assert.equal(get(target),oldBody);
  assert.equal(get(nav),oldNav);
  chmodSync(mapFile,0o600);
  const a = run(plan);
  assert.equal(a.state,"preview");
  assert.deepEqual(a.changes.map(c=>c.path),[target,nav]);
  assert.equal(a.changes[0].before,oldBody);
  assert.equal(a.changes[1].before,oldNav);
  assert.match(a.changes[1].after,/%23/);
  assert.match(a.changes[1].after,/%28/);
  assert.equal(get(target),oldBody);
  assert.equal(get(nav),oldNav);
  assert.equal(run(plan,"0".repeat(64)).state,"preview_changed");
  assert.equal(get(target),oldBody);

  // No fallback to a good persistent registry when the override is malformed.
  env.PWIKI_PROJECT_MAP = "{invalid";
  assert.equal(run(plan,a.token).state,"invalid_map");
  assert.equal(get(target),oldBody);
  delete env.PWIKI_PROJECT_MAP;
  assert.equal(run({...plan,projectId:"missing"},a.token).state,"unknown_project");
  assert.equal(get(nav),oldNav);
  const applied=run(plan,a.token);
  assert.equal(applied.state,"reachable");
  assert.deepEqual(applied.writes,[target,nav]);
  assert.equal(applied.refreshRequired,true);
  assert.equal(get(target),plan.after);
  assert.equal(get(nav),a.changes[1].after);
  assert.equal(statSync(join(repository,target)).mode & 0o777,0o640);
  assert.equal(run(plan,a.token).writes.length,0);

  // A stale approval cannot overwrite even a single byte in somebody else's newer body.
  const second={...plan,after:"# 结果 v2\n"};
  const b=run(second);
  seed(target,"# Reviewer edit\n");
  assert.equal(run(second,b.token).state,"preview_changed");
  assert.equal(get(target),"# Reviewer edit\n");

  // Markdown reference links count as reachable; frontmatter and fenced examples do not.
  const dest="%E6%B5%8B%E8%AF%95%20%231%28%CE%B1%29.md";
  seed(nav,"# checks\n\n[existing][review]\n\n[review]: "+dest+"\n");
  assert.deepEqual(run(second).changes.map(c=>c.path),[target]);
  seed(nav,"---\nexample: '[example]("+dest+")'\n---\n\n# checks\n\n```md\n[not a link]("+dest+")\n```\n");
  assert.deepEqual(run(second).changes.map(c=>c.path),[target,nav]);
  seed(nav,"# checks\n\n```md\n");
  assert.equal(run(second).state,"review_navigation_syntax");

  // Prevent cross-project, nested-project, traversal, symlink (including same-source),
  // hard-link and direct overwrite of entry/navigation before opening the target.
  seed(nav,oldNav);
  symlinkSync(join(repository,target),join(repository,"proj/link.md"));
  linkSync(join(repository,"public/index.md"),join(repository,"proj/hard.md"));
  symlinkSync(join(repository,"public"),join(repository,"proj/alias"));
  for (const path of ["public/index.md","proj/.hidden/start.md","proj/../public/index.md",nav,entry]) {
    assert.equal(run({...plan,target:path}).state,"outside_project",path);
  }
  for (const path of ["proj/link.md","proj/alias/index.md"]) assert.equal(run({...plan,target:path}).state,"unsafe_path",path);
  assert.equal(run({...plan,target:"proj/hard.md"}).state,"unsafe_file");
  assert.equal(get("public/index.md"),"# unrelated\n");
  seed("proj/bad.md",Buffer.from([0xc3,0x28]));
  assert.equal(run({...plan,target:"proj/bad.md"}).state,"unreadable_file");

  // Fault injection: after body has landed, independent navigation writer changes
  // it. New preview (different token) after reconciliation only writes navigation.
  const previousMap=process.env.PWIKI_PROJECT_MAP;
  process.env.PWIKI_PROJECT_MAP=map;
  try {
    const c=preview(source,second);
    const partial=await withWorkspaceWrite(()=>applyPrepared(source,second,c.token,async (s,change)=>{
      assert.equal(change.before.path,target);
      seed(target,change.after);
      seed(nav,oldNav+"\r\n新审查\r\n");
    }));
    assert.equal(partial.state,"navigation_pending");
    assert.deepEqual(partial.writes,[target]);
    assert.equal(partial.observed.bodyMatches,true);
    assert.equal(partial.observed.navigationMatches,false);
    const fresh=run(second);
    assert.deepEqual(fresh.changes.map(x=>x.path),[nav]);
    assert.notEqual(fresh.token,c.token);
    const repaired=run(second,fresh.token);
    assert.equal(repaired.state,"reachable");
    assert.deepEqual(repaired.writes,[nav]);
    assert.match(get(nav),/新审查/);
    assert.equal(get(target),second.after);

    // The persistent registry can change while the first body write is in
    // progress. A new nested exclusion must stop the entire remaining receipt,
    // even when the navigation page itself would still have been writable.
    delete process.env.PWIKI_PROJECT_MAP;
    seed(nav,oldNav);
    seed("proj/new-area/start.md","# new nested project\n");
    const third={...plan,after:"# 结果 v3\n"};
    const d=preview(source,third);
    assert.equal(d.state,"preview");
    const routeChanged=await withWorkspaceWrite(()=>applyPrepared(source,third,d.token,async (s,change)=>{
      assert.equal(change.before.path,target);
      seed(target,change.after);
      const changedMap=[...JSON.parse(map),{sourceId:source.id,id:"new-area",root:"proj/new-area",entry:"proj/new-area/start.md"}];
      writeFileSync(mapFile,JSON.stringify(changedMap));
    }));
    assert.equal(routeChanged.state,"navigation_pending");
    assert.equal(routeChanged.reason,"project_route_changed");
    assert.deepEqual(routeChanged.writes,[target]);
    assert.equal(get(nav),oldNav);
    assert.equal(get(target),third.after);
    assert.equal(routeChanged.observed,undefined);
  } finally {
    if (previousMap === undefined) delete process.env.PWIKI_PROJECT_MAP;
    else process.env.PWIKI_PROJECT_MAP=previousMap;
  }
});
