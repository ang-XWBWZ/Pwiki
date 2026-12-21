import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const script=fileURLToPath(new URL("./install-user-service.sh",import.meta.url));
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),"pwiki-unit-"));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const bin=join(root,"bin"),data=join(root,"wiki"),prefix=join(root,"prefix"),config=join(root,"config");
  for(const p of [bin,data,prefix,config])mkdirSync(p);
  function exe(name,text){writeFileSync(join(bin,name),"#!/bin/sh\n"+text+"\n",{mode:0o700});}
  for(const n of ["core","api","webpage"]){const p=join(prefix,"@llangtop","pwiki-"+n);mkdirSync(join(p,"dist"),{recursive:true});writeFileSync(join(p,"package.json"),'{"version":"1.6.0"}');writeFileSync(join(p,"dist/server.js"),"");}
  exe("npm",'printf "%s\\n" "$PREFIX"');exe("id",'echo 1000');
  exe("ss",'if [ "$OCCUPIED" = 1 ] || [ -f "$ROOT/active" ]; then echo "LISTEN 0 511 127.0.0.1:4319 0.0.0.0:* users:((node,pid=77,fd=1))"; fi');
  exe("systemd-analyze",'exit 0');
  exe("systemctl",`printf '%s\\n' "$*" >> "$ROOT/calls"
case "$2" in
  is-active) [ -f "$ROOT/active" ];;
  start) [ "$FAIL_START" != 1 ] && touch "$ROOT/active";;
  show) if [ "$3" = "--property=MainPID" ]; then echo 77; else echo not-found; fi;;
  *) exit 0;;
esac`);
  exe("curl",'echo \'{"ok":true,"value":{"files":0}}\'');
  const path=join(config,"systemd/user/pwiki-web.service");
  const env={...process.env,WIKI_HOME:data,HOME:root,XDG_CONFIG_HOME:config,ROOT:root,PREFIX:prefix,PATH:bin+":"+process.env.PATH};
  const run=(args,more)=>spawnSync("bash",[script,args],{encoding:"utf8",env:{...env,...more}});
  return {root,path,data,prefix,run};
}
test("preview is loopback-only, private and has no side effects; invalid args and symlink homes fail",t=>{
  const f=fixture(t),r=f.run("--preview");assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/--host 127\.0\.0\.1 --port 4319 .* --no-source-management/);assert.match(r.stdout,/UMask=0077/);assert.equal(existsSync(f.path),false);
  assert.notEqual(f.run("--wrong").status,0);assert.notEqual(f.run("--preview",{PWIKI_WEB_PORT:"65536"}).status,0);
  const link=join(f.root,"link");symlinkSync(f.data,link);assert.notEqual(f.run("--preview",{WIKI_HOME:link}).status,0);
});
test("occupied port and mismatched existing unit are left untouched",t=>{
  const f=fixture(t);assert.notEqual(f.run("--install",{OCCUPIED:"1"}).status,0);assert.equal(existsSync(f.path),false);
  mkdirSync(join(f.root,"config/systemd/user"),{recursive:true});writeFileSync(f.path,"old");
  assert.notEqual(f.run("--install").status,0);assert.equal(readFileSync(f.path,"utf8"),"old");
});
test("render only an all-matching, supported package version",t=>{
  const f=fixture(t);
  const set=(n,v)=>writeFileSync(join(f.prefix,"@llangtop","pwiki-"+n,"package.json"),JSON.stringify({version:v}));
  set("core","1.7.0-rc.1");assert.notEqual(f.run("--preview").status,0);
  for(const n of ["api","webpage"])set(n,"1.7.0-rc.1");
  const r=f.run("--preview");assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Description=Pwiki 1\.7\.0-rc\.1 /);
  for(const n of ["core","api","webpage"])set(n,"unexpected");assert.notEqual(f.run("--preview").status,0);
});
test("start failure removes only our new unit; successful install is reusable",t=>{
  const f=fixture(t);const bad=f.run("--install",{FAIL_START:"1"});assert.notEqual(bad.status,0,bad.stdout);assert.equal(existsSync(f.path),false);
  const ok=f.run("--install");assert.equal(ok.status,0,ok.stderr);const first=readFileSync(f.path,"utf8");assert.match(ok.stdout,/Ready at/);
  assert.equal(f.run("--install").status,0);assert.equal(readFileSync(f.path,"utf8"),first);
});
