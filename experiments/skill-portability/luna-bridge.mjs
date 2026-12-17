// Local fixture bridge for internal agent trials. Only synthetic workspaces are mounted.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { action, discovery, session } from "./run.mjs";
import { TASKS, prepare } from "./fixtures.mjs";

const [directory, seedArg = "21115"] = process.argv.slice(2);
if (!directory || !/^\d+$/.test(seedArg)) throw Error("Usage: luna-bridge.mjs NEW_DIR [SEED]");
const out = resolve(directory), socket = join(out,"mcp.sock"), seed = Number(seedArg);
await mkdir(out,{mode:0o700});
const short = await readFile(new URL("../../skills/pwiki/SKILL.md",import.meta.url),"utf8");
const stages = new Map();
for (const condition of ["off","short"]) for (const caseId of TASKS) {
  const key = condition + "-" + caseId, root = join(out,"work-"+key);
  await mkdir(join(root,"project"),{recursive:true,mode:0o700});
  const fixture = await session(root, ({project,call})=>prepare(caseId,{project,call,seed}));
  const tools = await session(root, async ({client})=>JSON.parse(discovery((await client.listTools()).tools,false)));
  stages.set(key,{condition,caseId,root,fixture,tools,trace:[],turns:0,closed:false,busy:false});
}

function reply(res, status, data) {
  res.writeHead(status,{"Content-Type":"application/json"});
  res.end(JSON.stringify(data));
}
async function finish(stage, key, final, stop) {
  stage.closed = true;
  const {root,fixture,condition,caseId,trace,turns} = stage;
  const score = await session(root, ({call})=>fixture.score({call,trace,final}));
  await writeFile(join(out, key+".json"),JSON.stringify({
    model:"gpt-6-luna",reasoningEffort:"low",condition,caseId,seed,
    prompt:fixture.prompt,trace,turns,final,stop,score,
  },null,2)+"\n",{flag:"wx",mode:0o600});
}
const server = createServer(async (req,res)=>{
  const key = req.url?.slice(1), stage = stages.get(key);
  if (!stage) return reply(res,404,{error:"Unknown trial"});
  if (req.method==="GET") return reply(res,200,{task:stage.fixture.prompt,tools:stage.tools,
    ...(stage.condition==="short" ? {skill:short} : {}), maxTurns:8});
  if (req.method!=="POST" || stage.closed || stage.busy) return reply(res,409,{error:"Trial unavailable"});
  stage.busy = true;
  const end = async (stop) => { await finish(stage,key,"",stop); return reply(res,400,{error:stop}); };
  try {
    let raw="";
    for await(const chunk of req) {
      raw += chunk.toString("utf8");
      if (raw.length>16384) return await end("action_too_large");
    }
    stage.turns++;
    const next=action(raw);
    if (!next) return await end("invalid_action");
    if ("final" in next) {
      await finish(stage,key,next.final,"final");
      return reply(res,200,{recorded:true});
    }
    if (!stage.tools.some(t=>t.name===next.name)) return await end("unknown_tool");
    const r = await session(stage.root,({client})=>client.callTool(next));
    const e={name:next.name,args:next.arguments,isError:Boolean(r.isError),result:r.structuredContent??r.content,
      repeated:stage.trace.some(t=>t.name===next.name&&isDeepStrictEqual(t.args,next.arguments))};
    stage.trace.push(e);
    if(stage.turns===8) await finish(stage,key,"","turn_limit");
    return reply(res,200,{isError:e.isError,result:e.result,...(stage.closed?{closed:true}:{})});
  } catch (e) {
    stage.closed=true; console.error(key,e); return reply(res,500,{error:"Fixture infrastructure error"});
  } finally { stage.busy=false; }
});
await new Promise((ok, fail)=>server.once("error",fail).listen(socket,ok));
console.log(socket);
for(const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>server.close(async()=>{
  for(const s of stages.values()) await rm(s.root,{recursive:true,force:true});
}));
