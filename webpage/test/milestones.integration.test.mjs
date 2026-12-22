import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const v1 = "# Procedure\n\nMaximum retries: 3. Reference sample: MURALJASPER.\n";
const v2 = "# Procedure\n\nMaximum retries: 2. Changed sample: LILACCEDAR.\n";
const hash = content => createHash("sha256").update(content).digest("hex");
const webBin = fileURLToPath(new URL("../dist/server.js", import.meta.url));
const mcpBin = fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pwiki-milestone-qa-")), home = join(root,"db");
  const dirs = ["Alpha","Beta"].map(s => join(root,s)), ids = [];
  let proc, exit, url, client;
  async function stop() {
    await client?.close(); client = undefined;
    if (proc && proc.exitCode === null) proc.kill("SIGTERM");
    if (exit) await exit;
    proc = undefined;
  }
  t.after(async () => { try { await stop(); } finally { await rm(root,{force:true,recursive:true}); } });
  async function web(method, route, data) {
    const resp = await fetch(url+route, {method,
      ...(data ? {headers:{"content-type":"application/json"},body:JSON.stringify(data)} : {})});
    return {status:resp.status,...await resp.json()};
  }
  async function start() {
    proc = spawn(process.execPath, [webBin,"--port","0","--base-path",home,"--allow-source-management","--trusted-operator-writes"], {
      env:{...process.env,WIKI_HOME:home,WIKI_MODELS_DIR:join(root,"models")},stdio:["ignore","ignore","pipe"] });
    exit = once(proc,"exit");
    url = await new Promise((resolve,reject) => {
      const read = chunk => { const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk)); if (m) { proc.stderr.off("data",read); resolve(m[1]+"/api/v1"); } };
      proc.stderr.on("data",read); proc.once("error",reject);
      exit.then(([code]) => reject(new Error("web exited before listening: "+code)),reject);
    });
    if (ids.length === 0) for (const dir of dirs) {
      await mkdir(dir); await writeFile(join(dir,"policy.md"),v1);
      const result = await web("POST","/sources",{path:dir}); assert.equal(result.status,200,JSON.stringify(result));
      ids.push(result.value.source.id);
    }
    client = new Client({name:"independent-milestone-qa",version:"1"});
    const transport = new StdioClientTransport({command:process.execPath,args:[mcpBin],
      env:{PWIKI_TRUSTED_OPERATOR_WRITE:"1",WIKI_HOME:home,WIKI_MODELS_DIR:join(root,"models")},stderr:"pipe"});
    transport.stderr.on("data",()=>{}); await client.connect(transport);
  }
  async function tool(name, args) {
    const result = await client.callTool({name,arguments:args});
    return {ok:!result.isError, value:result.structuredContent ?? result.content};
  }
  await start();
  return {dirs,ids,home,web,tool,stop,start,
    http:args=>web("POST","/milestones",{sourceId:ids[0],...args}),
    mcp:(args,authorized=true)=> {
      const write=["save","close"].includes(args.op);
      return tool(write?"wiki_milestone_write":"wiki_milestone",{sourceId:ids[0],...args,...(write&&authorized?{authorization:"user"}:{})});
    },
  };
}
function ok(r) { assert.equal(r.ok,true,JSON.stringify(r).slice(0,1200)); return r.value; }
function denied(r) { assert.equal(r.ok,false,JSON.stringify(r).slice(0,1200)); return r.error ?? r.value; }
const save = (id,more={}) => ({op:"save",id,title:"Procedure "+id,engineering:"queue",notes:"Review notes "+id,
    items:[{id:"fact-"+id,text:"SHAREDPLAN "+id,state:"done",evidence:{path:"policy.md",contentHash:hash(v1)}}],
    expectedVersion:0,requestId:"new-"+id,...more});
const read = (id,view="current")=>({op:"read",id,view});
const close = (id,version,reason="completed")=>({op:"close",id,expectedVersion:version,reason,requestId:"close-"+id});
const summaryIds = value=>value.items.map(item=>item.id).sort();

test("L1 distinct Web and stdio MCP processes: discovery, metadata-only timeline, scoped facts and exact archive after empty-index restart", async t => {
  const f=await fixture(t);
  const [A,B]=f.ids;
  const tagA="HISTORICALBADGER", tagB="CURRENTTUNDRA", old="archived-round", live="running-round";
  const a=save(old); a.notes=tagA;
  const b=save(live); b.notes=tagB;
  ok(await f.http(a)); ok(await f.mcp(b));
  ok(await f.mcp({...save("unrelated"),sourceId:B}));
  const aBefore=ok(await f.mcp(read(old))); assert.equal(aBefore.notes,tagA);
  const receipt=ok(await f.http(close(old,aBefore.version)));
  assert.deepEqual(ok(await f.mcp(close(old,aBefore.version))),receipt,"lost HTTP response replayed by new transport");
  async function assertSurfaces() {
    for (const query of [f.http,f.mcp]) {
      assert.deepEqual(summaryIds(ok(await query({op:"list"}))),[live]);
      const history=ok(await query({op:"list",view:"history",engineering:"queue"}));
      assert.deepEqual(summaryIds(history),[old]); assert.ok(!JSON.stringify(history).includes(tagA),"history timeline must not load notes");
      assert.deepEqual(summaryIds(ok(await query({op:"list",view:"history",from:"2099-01-01T00:00:00Z"}))),[]);
      const shared=ok(await query({op:"search",q:"SHAREDPLAN"})).items;
      assert.deepEqual(shared.map(h=>[h.milestoneId,h.itemId]),[[live,"fact-"+live]]);
      const current=JSON.stringify(shared);
      assert.equal(ok(await query({op:"search",q:"MURALJASPER"})).items.length,0,"supporting document bytes are not self-certified current assertions");
      assert.ok(current.includes(live)); assert.ok(!current.includes(old),"archived association returned as current");
      const h=JSON.stringify(ok(await query({op:"search",q:"SHAREDPLAN",view:"history",ids:[old]})).items);
      assert.ok(h.includes(old)); assert.ok(!h.includes(live));
      assert.equal(ok(await query({op:"search",q:"SHAREDPLAN",view:"current",ids:[]})).items.length,0);
      denied(await query(read(old))); denied(await query({...read(old,"history"),sourceId:B}));
      const archive=ok(await query(read(old,"history"))); assert.equal(archive.notes,tagA);
      assert.equal(archive.status,"closed"); assert.equal(archive.items[0].id,"fact-"+old);
      assert.equal(archive.items[0].evidence.contentHash,hash(v1)); assert.equal(archive.items[0].evidence.content,v1);
      const liveRead=ok(await query(read(live))); assert.equal(liveRead.status,"active");
      assert.equal(liveRead.items[0].id,"fact-"+live); assert.equal(liveRead.items[0].evidence.contentHash,hash(v1));
      assert.equal(ok(await query({op:"search",q:tagA})).items.length,0,"explicit history must not mutate the next request's default");
    }
    for (const word of [tagA,"MURALJASPER"]) {
      const url=new URLSearchParams({sourceId:A,q:word,mode:"keyword"});
      const article=ok(await f.web("GET","/search?"+url)).results;
      const m=ok(await f.tool("wiki_search",{source:A,query:word,mode:"keyword"})).results;
      if(word===tagA) { assert.equal(article.length,0); assert.equal(m.length,0); }
      else { assert.ok(article.length>0,"original legacy Markdown available"); assert.ok(m.length>0); }
    }
  }
  await assertSurfaces();
  await f.stop();
  const shard=join(f.home,"sources",A);
  const derived=(await readdir(shard)).filter(n=>/^(index\.json|manifest\.json|bm25\.sqlite3(?:-wal|-shm)?)$/.test(n));
  assert.ok(derived.includes("index.json"),"expected existing source index");
  for(const n of derived) await rm(join(shard,n));
  await f.start(); ok(await f.web("POST","/refresh",{source:A}));
  await assertSurfaces();
});

test("L1 independently coordinated writers: CAS has one winner, exact replay is inert, stale close preserves live content", async t => {
  const f=await fixture(t), id="concurrent";
  const original=save(id); ok(await f.http(original));
  const base=ok(await f.mcp(read(id)));
  const copies=["a","b"].map((n)=>({...original,expectedVersion:base.version,notes:"Content of writer "+n,requestId:"edit-"+n}));
  const responses=await Promise.all([f.http(copies[0]),f.mcp(copies[1])]);
  assert.equal(responses.filter(r=>r.ok).length,1,JSON.stringify(responses));
  const winner=responses.findIndex(r=>r.ok), loser=1-winner;
  const changed=ok(await f.http(read(id))); assert.equal(changed.version,base.version+1); assert.equal(changed.notes,copies[winner].notes);
  assert.doesNotMatch(changed.notes,new RegExp(copies[loser].notes));
  const retry=winner===0?f.mcp:f.http;
  assert.deepEqual(ok(await retry(copies[winner])),ok(responses[winner]),"exact retry returns same receipt");
  denied(await retry({...copies[winner],notes:"different payload for spent request ID"}));
  denied(await f.http(close(id,base.version))); assert.deepEqual(ok(await f.mcp(read(id))),changed);
  const final=close(id,changed.version); ok(await f.mcp(final)); ok(await f.http(final));
  denied(await f.mcp({...copies[loser],requestId:"cannot-reopen",expectedVersion:changed.version+1}));
  assert.equal(ok(await f.http(read(id,"history"))).notes,copies[winner].notes);
});

test("L1 current acceptance evidence vs historical evidence; missing evidence and open work never pass as completed", async t => {
  const f=await fixture(t);
  const required=save("accept"),past=save("past"),unfinished=save("unfinished");
  past.items[0].evidence.purpose="historical"; unfinished.items[0].state="open";
  ok(await f.http(required)); ok(await f.http(past)); ok(await f.mcp(unfinished));
  denied(await f.mcp({...save("not-authorized")},false));
  assert.ok(!summaryIds(ok(await f.http({op:"list"}))).includes("not-authorized"));
  denied(await f.mcp(close("unfinished",1)));
  const fpin=ok(await f.http(read("accept"))).items[0].evidence;
  assert.equal(fpin.contentHash,hash(v1));
  await writeFile(join(f.dirs[0],"policy.md"),v2);
  for (const caller of [f.http,f.mcp]) {
    const normal=ok(await caller(read("accept")));
    assert.equal(normal.items[0].text,""); assert.equal(normal.items[0].draftText,undefined);
    const editing=ok(await caller({...read("accept"),edit:true}));
    assert.equal(editing.items[0].draftText,required.items[0].text);
    assert.equal(editing.items[0].text,"","editable draft is not a verified current fact");
  }
  const refused=denied(await f.http(close("accept",1)));
  assert.equal(refused.code,"EVIDENCE_CHANGED"); assert.equal(ok(await f.mcp(read("accept"))).version,1);
  ok(await f.mcp(close("past",1)));
  const snapshot=ok(await f.http(read("past","history"))).items[0].evidence;
  assert.equal(snapshot.content,v1,"historical evidence must not be eagerly rebound to v2"); assert.equal(snapshot.contentHash,hash(v1));
  await rm(join(f.dirs[0],"policy.md"));
  denied(await f.http({...close("accept",1),requestId:"close-unavailable"}));
  const transfer={...close("accept",1,"transferred"),followupId:"unfinished",requestId:"transfer-accept"};
  ok(await f.mcp(transfer)); const archived=ok(await f.http(read("accept","history")));
  assert.equal(archived.reason,"transferred"); assert.equal(archived.followupId,"unfinished");
  assert.equal(archived.items[0].evidence.content,v1); assert.equal(archived.items[0].evidence.contentHash,hash(v1));
});

test("L1 metadata time ranges are half-open and do not broaden a selected source or historical scope", async t => {
  const f=await fixture(t), id="earlier";
  ok(await f.mcp(save(id)));
  ok(await f.mcp(close(id,1))); const archived=ok(await f.http(read(id,"history")));
  assert.ok(Number.isFinite(Date.parse(archived.closedAt)));
  const justAfter=new Date(Date.parse(archived.closedAt)+1).toISOString();
  for(const call of [f.http,f.mcp]) {
    assert.deepEqual(summaryIds(ok(await call({op:"list",view:"history",from:archived.closedAt,to:justAfter}))),[id]);
    assert.deepEqual(summaryIds(ok(await call({op:"list",view:"history",to:archived.closedAt}))),[]);
    assert.deepEqual(summaryIds(ok(await call({op:"list",view:"history",engineering:"never-referenced"}))),[]);
    denied(await call({op:"search",view:"history",q:"SHAREDPLAN"}));
    assert.equal(ok(await call({op:"search",view:"history",q:"SHAREDPLAN",ids:[]})).items.length,0);
    assert.equal(ok(await call({op:"search",view:"history",q:"SHAREDPLAN",allHistory:true})).items.length,1);
    denied(await call({op:"list",sourceId:"unregistered-source"}));
  }
});

test("L1 transfer is atomic and retry-safe across real processes; target CAS and source history remain correct after restart",async t=>{
  const f=await fixture(t);
  const src=save("source-round"),target=save("successor");
  src.items.push({id:"carry",state:"open",text:"CARRYREMAINING",evidence:{path:"policy.md",contentHash:hash(v1)}});
  ok(await f.http(src)); ok(await f.mcp(target));
  const intent={...close(src.id,1,"transferred"),followupId:target.id};
  const stale={...target,notes:"must not replace incoming work",expectedVersion:1,requestId:"old-edit"};
  denied(await f.http({...intent,followupId:src.id,requestId:"self-transfer"}));
  assert.equal(ok(await f.http(read(src.id))).status,"active");
  const receipt=ok(await f.mcp(intent)); assert.deepEqual(ok(await f.http(intent)),receipt);
  denied(await f.http(stale));
  await f.stop(); await f.start();
  assert.equal(ok(await f.mcp(read(src.id,"history"))).items.find(x=>x.id==="carry").text,"CARRYREMAINING");
  const targetNow=ok(await f.http(read(target.id)));
  assert.equal(targetNow.version,2);
  const carried=targetNow.items.filter(x=>x.origin?.milestoneId===src.id&&x.origin?.itemId==="carry");
  assert.equal(carried.length,1); assert.equal(carried[0].text,"CARRYREMAINING");
  assert.equal(carried[0].evidence.content,v1); assert.equal(carried[0].state,"open");
  assert.equal(targetNow.items.length,2,"do not transfer completed work");
  const search=ok(await f.mcp({op:"search",q:"CARRYREMAINING"}));
  assert.deepEqual(search.items.map(h=>h.milestoneId),[target.id]);
});
