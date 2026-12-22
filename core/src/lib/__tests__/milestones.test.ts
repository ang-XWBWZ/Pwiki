import Database from "better-sqlite3";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { chmodSync,existsSync,mkdirSync,mkdtempSync,rmSync,statSync,symlinkSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WikiEngine } from "../../WikiEngine.js";
import { markdownHash } from "../parser.js";
import { migrateMilestoneLedger,milestoneOperation } from "../milestones.js";

let root: string, home: string, project: string, engine: WikiEngine, sourceId: string;
const original = "# P\r\n最多重试 3 次\r\n", path = "policy.md", hash = markdownHash(original);
const item = (id:string,state:"open"|"done"|"cancelled"="done",purpose:"acceptance"|"historical"="acceptance") =>
  ({id,text:"claim "+id,state,evidence:{path,contentHash:hash,purpose}});
const op = (d: Record<string,unknown>) => milestoneOperation(engine,{sourceId,...d}) as any;
function save(id:string,items:unknown[]=[],extra:Record<string,unknown>={}) {
  return op({op:"save",id,title:"Title "+id,notes:"notes "+id,items,requestId:"save-"+id,expectedVersion:0,...extra});
}
function close(id:string, reason="completed", extra:Record<string,unknown>={}) {
  return op({op:"close",id,reason,requestId:"close-"+id,expectedVersion:1,...extra});
}
beforeEach(async() => {
  root=mkdtempSync(join(tmpdir(),"pwiki-milestone-")); home=join(root,"home"); project=join(root,"wiki"); mkdirSync(project);
  writeFileSync(join(project,path),original); engine=new WikiEngine({basePath:home});
  engine.addSource(project); await engine.loadSource(project); sourceId=engine.sourceRefs[0].id;
});
afterEach(async()=>{await engine.dispose();rmSync(root,{recursive:true,force:true});});
describe("milestone lifecycle",()=>{
  it("nonmutating read does not create storage; exact source required",()=>{
    expect(op({op:"list"}).items).toEqual([]);expect(existsSync(join(home,"milestones-v1.sqlite3"))).toBe(false);expect(existsSync(join(project,".pwiki"))).toBe(false);
    expect(()=>op({op:"list",sourceId:project})).toThrowError(expect.objectContaining({code:"UNKNOWN_SOURCE"}));
    expect(()=>op({op:"read",id:"x"})).toThrowError(expect.objectContaining({code:"NOT_FOUND"}));
  });
  it("CAS, retries across closure and correct historical scope",()=>{
    const a=save("A",[item("a")]);expect(a).toEqual(save("A",[item("a")]));
    expect(()=>save("A",[],{requestId:"other"})).toThrowError(expect.objectContaining({code:"VERSION_CONFLICT"}));
    expect(()=>save("A",[],{})).toThrowError(expect.objectContaining({code:"REQUEST_ID_REUSED"}));
    const b=close("A");expect(b).toEqual(close("A"));expect(b.version).toBe(2);
    expect(save("A",[item("a")])).toEqual(a);expect(op({op:"list"}).items).toEqual([]);
    expect(()=>op({op:"read",id:"A"})).toThrowError(expect.objectContaining({code:"NOT_FOUND"}));
    expect(op({op:"read",id:"A",view:"history"}).items[0].evidence.content).toBe(original);
    expect(()=>save("A",[],{expectedVersion:2,requestId:"fresh"})).toThrowError(expect.objectContaining({code:"ALREADY_CLOSED"}));
  });
  it("shared evidence stays available through independent current and archived relationships",()=>{
    save("A",[{...item("archived"),text:"最多重试 A"}]);save("B",[{...item("active"),text:"最多重试 B"}]);close("A");
    expect(op({op:"search",q:"最多重试"}).items.map((h:any)=>[h.id,h.itemId,h.field])).toEqual([["B","active","item"]]);
    expect(op({op:"search",q:"最多重试",view:"history",ids:["A"]}).items.map((h:any)=>[h.id,h.itemId,h.field])).toEqual([["A","archived","item"],["A","archived","evidence"]]);
    expect(op({op:"search",q:"最多重试",view:"history",ids:[]}).items).toEqual([]);
    expect(()=>op({op:"search",q:"最多重试",view:"history"})).toThrowError(expect.objectContaining({code:"INVALID_REQUEST"}));
    expect(op({op:"search",q:"最多重试",view:"history",allHistory:true}).items).toHaveLength(2);
    expect(op({op:"search",q:"重试 3 次"}).items).toHaveLength(0); // old text in raw source is not a current milestone fact
  });
  it("stale current claims withheld; edit requires explicit draft view and cannot silently erase item",()=>{
    save("A",[item("old")]);writeFileSync(join(project,path),"# New");
    const current=op({op:"read",id:"A"}).items[0];expect(current.text).toBe("");expect(current.draftText).toBeUndefined();
    expect(current.evidence).toMatchObject({state:"review"});expect(current.evidence.content).toBeUndefined();
    expect(op({op:"read",id:"A",edit:true}).items[0].draftText).toBe("claim old");
    expect(op({op:"search",q:"claim old"}).items).toEqual([]);
    expect(()=>close("A")).toThrowError(expect.objectContaining({code:"EVIDENCE_CHANGED"}));
    expect(()=>save("A",[{...item("old"),text:""}],{requestId:"edit",expectedVersion:1})).toThrowError(expect.objectContaining({code:"INVALID_REQUEST"}));
    close("A","cancelled");expect(op({op:"read",id:"A",view:"history"}).items[0].evidence.content).toBe(original);
  });
  it("historical-only evidence does not veto completion; old bytes retained",()=>{
    save("A",[item("past","done","historical")]);writeFileSync(join(project,path),"# Latest");close("A");
    expect(op({op:"read",id:"A",view:"history"}).items[0].evidence).toMatchObject({state:"historical",content:original});
  });
  it("missing evidence remains missing; a matching blob from another milestone is not proof",()=>{
    save("A",[item("a")]);rmSync(join(project,path));save("B",[item("b")]);close("B","cancelled");
    const ref=op({op:"read",id:"B",view:"history"}).items[0].evidence;expect(ref.state).toBe("missing");expect(ref.content).toBeUndefined();
  });
  it("transfer carries only open work, with provenance, atomically and once",()=>{
    save("A",[item("old","open"),item("done")]);save("B",[]);
    expect(()=>close("A")).toThrowError(expect.objectContaining({code:"OPEN_ITEMS"}));
    expect(()=>close("A","transferred",{followupId:"A"})).toThrowError(expect.objectContaining({code:"FOLLOWUP_REQUIRED"}));
    const a=close("A","transferred",{followupId:"B"});expect(close("A","transferred",{followupId:"B"})).toEqual(a);
    const b=op({op:"read",id:"B"});expect(b.version).toBe(2);expect(b.items).toHaveLength(1);
    expect(b.items[0]).toMatchObject({state:"open",text:"claim old",origin:{milestoneId:"A",itemId:"old"}});
    expect(op({op:"read",id:"A",view:"history"}).items).toHaveLength(2);
  });
  it("transfer capacity failure leaves both milestones unchanged",()=>{
    save("A",[item("a","open")]);save("B",Array.from({length:128},(_,i)=>({id:"j"+i,text:"text",state:"done"})));
    expect(()=>close("A","transferred",{followupId:"B"})).toThrowError(expect.objectContaining({code:"TRANSFER_CAPACITY"}));
    expect(op({op:"read",id:"A"}).version).toBe(1);expect(op({op:"read",id:"B"}).items.length).toBe(128);
  });
  it("timeline returns metadata only, paginates ties, filters half-open UTC bounds and groups",()=>{
    save("A",[],{engineering:"one"});save("B",[],{engineering:"two"});const closed=close("A");
    const history=op({op:"list",view:"history",from:closed.closedAt,engineering:"one"});expect(history.items.map((r:any)=>r.id)).toEqual(["A"]);
    expect(history.items[0].notes).toBeUndefined();expect(op({op:"list",view:"history",to:closed.closedAt}).items).toHaveLength(0);
    const one=op({op:"list",view:"all",limit:1});expect(one.nextOffset).toBe(1);
    expect(op({op:"list",view:"all",limit:1,offset:1}).items[0].id).not.toBe(one.items[0].id);
  });
  it("rejects hidden or ambiguous evidence paths and duplicate item identities",()=>{
    expect(()=>save("a",[item("z"),item("z")])).toThrowError(expect.objectContaining({code:"INVALID_REQUEST"}));
    for (const bad of ["../policy.md","/policy.md",".secrets/policy.md","nested\\policy.md","node_modules/policy.md"])
      expect(()=>save("a",[{...item("z"),evidence:{path:bad,contentHash:hash}}])).toThrowError(expect.objectContaining({code:"INVALID_REQUEST"}));
  });
  it("reads the repository lifecycle after rebuilding from an empty index home",async()=>{
    save("fresh",[item("a")]); close("fresh");
    expect(existsSync(join(home,"milestones-v1.sqlite3"))).toBe(false);
    const repo = join(project,".pwiki","milestones-v2.sqlite3");
    expect(existsSync(repo)).toBe(true);
    await engine.dispose();
    const copy=join(root,"renamed-repository");mkdirSync(copy);
    const { cpSync }=await import("node:fs");
    cpSync(project,copy,{recursive:true});
    chmodSync(join(copy,".pwiki"),0o700);
    engine = new WikiEngine({basePath:join(root,"new-cache")});
    engine.addSource(copy);await engine.loadSource(copy);
    sourceId=engine.sourceRefs[0].id;
    const r=op({op:"read",id:"fresh",view:"history"});
    expect(r.sourceId).toBe(sourceId);
    expect(r.items[0].evidence.content).toBe(original);
    expect(close("fresh").sourceId).toBe(sourceId);
  });
  it("previews and explicitly migrates all legacy rows without changing the old database",async()=>{
    save("legacy",[item("old")]); const oldClose=close("legacy");
    const repo=join(project,".pwiki","milestones-v2.sqlite3");
    const {readFileSync,renameSync}=await import("node:fs");
    const legacy=join(home,"milestones-v1.sqlite3"); renameSync(repo,legacy);
    const db=new Database(legacy);
    db.transaction(()=>{
      for (const table of ["milestones","milestone_objects","milestone_requests"]) db.prepare("UPDATE "+table+" SET source=?").run(sourceId);
    })();db.close();
    const before=readFileSync(legacy);
    expect(migrateMilestoneLedger(engine,sourceId)).toMatchObject({status:"preview",milestones:1,evidence:1,receipts:2});
    expect(existsSync(repo)).toBe(false);
    expect(op({op:"read",id:"legacy",view:"history"}).items[0].evidence.content).toBe(original);
    expect(()=>save("new")).toThrowError(expect.objectContaining({code:"LEDGER_MIGRATION_REQUIRED"}));
    expect(migrateMilestoneLedger(engine,sourceId,true)).toMatchObject({status:"migrated"});
    expect(readFileSync(legacy)).toEqual(before);
    expect(op({op:"read",id:"legacy",view:"history"}).items[0].evidence.content).toBe(original);
    expect(close("legacy")).toEqual(oldClose);
    expect(migrateMilestoneLedger(engine,sourceId,true)).toMatchObject({status:"repository_exists"});
    save("new"); expect(readFileSync(legacy)).toEqual(before);
  });
  it("rejects unsafe repository storage without falling back to the index home",()=>{
    if(process.platform==="win32") return;
    const outside=join(root,"out");mkdirSync(outside, {mode:0o700});
    symlinkSync(outside,join(project,".pwiki"));
    expect(()=>save("x")).toThrowError(expect.objectContaining({code:"LEDGER_UNSAFE"}));
    expect(existsSync(join(outside,"milestones-v2.sqlite3"))).toBe(false);
    expect(existsSync(join(home,"milestones-v1.sqlite3"))).toBe(false);
  });
  it("Unix ledger does not expose captured Markdown through permissive file modes or links",()=>{
    if (process.platform==="win32") return;
    const f=join(project,".pwiki","milestones-v2.sqlite3");save("a");
    expect(statSync(f).mode & 0o777).toBe(0o600);chmodSync(f,0o644);
    expect(()=>op({op:"list"})).toThrowError(expect.objectContaining({code:"LEDGER_UNSAFE"}));
    rmSync(f);symlinkSync(join(root,"absent"),f);
    expect(()=>save("a")).toThrowError(expect.objectContaining({code:"LEDGER_UNSAFE"}));
    expect(existsSync(join(root,"absent"))).toBe(false);
  });
});
