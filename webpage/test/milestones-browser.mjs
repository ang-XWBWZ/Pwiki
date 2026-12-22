// Opt-in real Chrome smoke, with isolated state and synthetic documents only.
// Supply PWIKI_PLAYWRIGHT_MODULE/PWIKI_CHROMIUM as in console-browser.mjs.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startPwikiWebpage } from "../dist/server.js";
const pw = process.env.PWIKI_PLAYWRIGHT_MODULE;
const { chromium } = await import(pw ? pathToFileURL(pw).href : "playwright");
const root = await mkdtemp(join(tmpdir(),"pwiki-ms-browser-")), home=join(root,"db");
const app=await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true,port:0,basePath:home,backgroundEmbeddings:false});
const base="http://127.0.0.1:"+app.server.address().port, ids=[];
let browser;
const marker="Historic record OPAQUEMARBLE", edited="New draft preserved OPAQUEMARBLE", title="合作交接 JANYS";
try {
  for(const label of ["Alpha","Beta"]) {
    const dir=join(root,label); await mkdir(dir); await writeFile(join(dir,"readme.md"),"# "+label+"\n");
    app.service.engine.addSource(dir); await app.service.engine.loadSource(dir,{keywordOnly:true});
    ids.push(app.service.engine.sourceRefs.find(x=>x.path===dir).id);
  }
  const [A,B]=ids; const errors=[];
  browser=await chromium.launch({headless:true,executablePath:process.env.PWIKI_CHROMIUM,
    args:process.env.PWIKI_CHROMIUM_NO_SANDBOX ? ["--no-sandbox"] : []});
  const desktop=await browser.newPage({viewport:{width:1360,height:900},serviceWorkers:"block"});
  desktop.setDefaultTimeout(6000); desktop.on("pageerror",e=>errors.push(String(e)));
  const calls=[]; desktop.on("request",r=>{
    if(r.url().endsWith("/api/v1/milestones") && r.method()==="POST") calls.push(r.postDataJSON());
  });
  async function enter(p,source) {
    await p.goto(base);
    await p.locator("#toggle-console").click();
    await p.locator("#console-source").selectOption(source);
    await p.locator("#ms-new").waitFor();
  }
  const text=(p,css,value)=>p.waitForFunction(([c,x])=>document.querySelector(c)?.textContent?.includes(x),[css,value]);
  const response=(p,op)=>p.waitForResponse(r=>r.url().endsWith("/api/v1/milestones")&&r.request().postDataJSON()?.op===op);
  await enter(desktop,A);
  await desktop.locator("#ms-new").click();
  await desktop.locator("#ms-title").fill(title);
  await desktop.locator("#ms-notes").fill(marker);
  await desktop.locator("#ms-engineering").fill("lab");
  await desktop.locator("#ms-add-item").click();
  await desktop.locator("[data-ms-item-text]").last().fill("核对此次归档");
  await desktop.locator("[data-ms-item-state]").last().selectOption("done");
  const citation=desktop.locator(".ms-cite-form").last();
  await citation.locator("summary").click(); await citation.locator("[data-ms-evidence-path]").fill("readme.md");
  await citation.locator("[data-ms-pin]").click(); await text(desktop,"#ms-status","已核对");
  const saved=response(desktop,"save"); await desktop.locator("#ms-save").click();
  const savedResponse=await saved; assert.equal(savedResponse.status(),200,await savedResponse.text());
  const id=savedResponse.request().postDataJSON().id;
  await text(desktop,"#ms-detail",marker);
  const expectedHash=savedResponse.request().postDataJSON().items.at(-1).evidence.contentHash;
  assert.match(expectedHash,/^[a-f0-9]{64}$/);
  await desktop.locator("#ms-edit").click(); await desktop.locator("#ms-notes").fill(edited);
  desktop.once("dialog",d=>d.dismiss());
  await desktop.locator("#console-source").selectOption(B);
  assert.equal(await desktop.locator("#console-source").inputValue(),A);
  assert.equal(await desktop.locator("#ms-notes").inputValue(),edited);
  const savedAgain=response(desktop,"save"); await desktop.locator("#ms-save").click();
  assert.equal((await savedAgain).status(),200); await text(desktop,"#ms-detail",edited);
  await desktop.locator("#ms-filter-engineering").fill("lab");
  await desktop.locator("#ms-apply").click(); await desktop.locator('[data-ms-open="'+id+'"]').first().waitFor();
  await desktop.locator("#ms-query").fill("OPAQUEMARBLE"); const filtered=response(desktop,"search");
  await desktop.locator("#ms-search").click();
  const queryApplied=await filtered; assert.equal(queryApplied.request().postDataJSON().engineering,"lab");
  await text(desktop,"#ms-hits","OPAQUEMARBLE");
  await desktop.locator('[data-ms-open="'+id+'"]').first().click();
  await desktop.locator("#ms-close-reason").selectOption("completed");
  desktop.once("dialog",d=>d.accept());
  const done=response(desktop,"close"); await desktop.locator("#ms-close").click();
  const closeReply=await done; assert.equal(closeReply.status(),200,await closeReply.text());
  await desktop.waitForFunction(s=>!document.querySelector("#milestones")?.textContent.includes(s),edited);
  calls.length=0; const history=response(desktop,"list"); await desktop.locator("#ms-history").click(); await history;
  await desktop.locator('[data-ms-open="'+id+'"]').waitFor();
  assert.equal(calls.filter(x=>x.op==="read"&&x.view==="history").length,0,"timeline auto-expanded archive");
  assert.ok(!(await desktop.locator("#milestones").innerText()).includes(edited));
  await desktop.locator('[data-ms-scope="'+id+'"]').check();
  await desktop.locator("#ms-query").fill("OPAQUEMARBLE");
  const searched=response(desktop,"search"); await desktop.locator("#ms-search").click();
  const actual=await searched; assert.deepEqual(actual.request().postDataJSON().ids,[id]); assert.equal(actual.status(),200);
  await text(desktop,"#ms-hits","OPAQUEMARBLE");
  await desktop.locator('[data-ms-open="'+id+'"]').first().click();
  await text(desktop,"#ms-detail",edited);
  assert.equal(await desktop.locator("#ms-edit").isVisible(),false);
  await desktop.locator("#ms-detail .console-citation > summary").last().click();
  assert.equal(await desktop.locator("#ms-detail .console-citation pre").last().innerText(),"# Alpha\n");
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1,serviceWorkers:"block"});
  mobile.setDefaultTimeout(6000); mobile.on("pageerror",e=>errors.push(String(e)));
  await enter(mobile,A);
  assert.ok(!(await mobile.locator("#milestones").innerText()).includes(edited),"fresh session restored old archive as current");
  await mobile.locator("#ms-history").click(); await mobile.locator('[data-ms-open="'+id+'"]').first().click();
  await text(mobile,"#ms-detail",edited);
  assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"mobile page overflows");
  if(process.env.PWIKI_SCREENSHOT_DIR) {await mkdir(process.env.PWIKI_SCREENSHOT_DIR,{recursive:true});
    await desktop.screenshot({path:join(process.env.PWIKI_SCREENSHOT_DIR,"pwiki-milestone-desktop.png")});
    await mobile.screenshot({path:join(process.env.PWIKI_SCREENSHOT_DIR,"pwiki-milestone-mobile.png")});}
  // Hold an actual historical response across a project switch. Deliver it
  // only after B's current list is painted; an earlier body must not reappear.
  let captured, release;
  const queued=new Promise(resolve=>{captured=resolve}), barrier=new Promise(resolve=>{release=resolve});
  const handler=async route=>{
    const query=route.request().postDataJSON();
    if(query.op!=="read"||query.sourceId!==A||query.view!=="history") {await route.continue();return;}
    const res=await route.fetch(); captured(); await barrier; await route.fulfill({response:res});
  };
  await mobile.route("**/api/v1/milestones",handler);
  await mobile.locator('[data-ms-open="'+id+'"]').first().click(); await queued;
  const bList=mobile.waitForResponse(r=>r.url().endsWith("/api/v1/milestones")&&r.request().postDataJSON()?.sourceId===B);
  try {await mobile.locator("#console-source").selectOption(B); assert.equal((await bList).status(),200);}
  finally {release();}
  await mobile.waitForLoadState("networkidle"); await mobile.unroute("**/api/v1/milestones",handler);
  await mobile.waitForFunction(s=>!document.querySelector("#milestones")?.textContent.includes(s),edited);
  assert.deepEqual(errors,[]);
  console.log("Chrome milestone closure: create/continue, dirty project switch, scoped historical search, no implicit history read, read-only closed detail, mobile cold handoff and isolation passed");
} finally {
  await browser?.close(); await app.close(); await rm(root,{recursive:true,force:true});
}
