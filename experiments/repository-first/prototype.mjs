// Standalone local adapter. Host supplies map and grants; neither comes from repository Markdown.
import posix from 'node:path/posix';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const req=createRequire(posix.join(process.env.PWIKI_CHECKOUT,'package.json'));
const {unified}=await import(pathToFileURL(req.resolve('unified')));
const {default:md}=await import(pathToFileURL(req.resolve('remark-parse')));
function clean(s){return typeof s==='string' && s.length>0 && !/[\\\x00-\x1f?#%]/.test(s) && s.split('/').every(x=>x && x!=='.' && x!=='..');}
const within=(p,r)=>r==='' || p===r || p.startsWith(r+'/');
const bad=code=>({state:code,writes:[]});
export function select(rows,source,id){
  if (!source) return bad('choose_repository');
  const m=rows.filter(x=>x.source===source);
  if(m.some(x=>!x.id || !(x.root===''||clean(x.root)) || !clean(x.entry) || !within(x.entry,x.root) || !x.entry.endsWith('.md')) ||
     new Set(m.map(x=>x.id)).size!==m.length || new Set(m.map(x=>x.root)).size!==m.length) return bad('bad_registry');
  if(!id) return {state:'choose_project',candidates:m.map(x=>({id:x.id,root:x.root,entry:x.entry})),writes:[]};
  const project=m.find(x=>x.id===id); if(!project) return bad('unknown_project');
  const owns=p=>clean(p) && m.filter(x=>within(p,x.root)).sort((a,b)=>b.root.length-a.root.length)[0]?.id===id;
  return owns(project.entry)?{state:'selected',project,owns}:bad('bad_registry');
}
// This MVP supports a declared entry -> optional topic hub -> target. It doesn't walk arbitrary vault files.
// For unsupported navigation syntax, decline to append: do not assume no link exists.
function links(content,file){
  const tree=unified().use(md).parse(content), defs=new Map(), urls=[];
  function walk(n){if(n.type==='definition'){if(!defs.has(n.identifier))defs.set(n.identifier,n.url);}
    if(n.type==='link'||n.type==='linkReference')urls.push(n); return (n.children||[]).flatMap(walk);}
  walk(tree);
  return new Set(urls.flatMap(n=>{
    const u=(n.type==='link'?n.url:defs.get(n.identifier))||'';
    if(!u||u.startsWith('/')||u.startsWith('#')||/^[A-Za-z][\w+.-]*:/.test(u))return [];
    try{const p=decodeURIComponent(u.split(/[?#]/)[0]); return clean(posix.normalize(posix.join(posix.dirname(file),p)))?[posix.normalize(posix.join(posix.dirname(file),p))]:[];}catch{return [];}
  }));
}
const same=(a,b)=>a===b;
export async function publish({rows,plan:p,grant,read,modify}){
  const selection=select(rows,p.source,p.project);
  if(selection.state!=='selected')return selection;
  const {project,owns}=selection;
  const nav=p.hub||project.entry;
  if(!owns(p.target)||!owns(nav)||!p.target.endsWith('.md')||!nav.endsWith('.md')||
     p.target===nav||p.target===project.entry||(typeof p.after!=='string'||!p.after.trim()||p.after.length>240000)||!p.base||!p.navBase||
     !/^[\p{L}\p{N} ._–-]{1,100}$/u.test(p.label)) return bad('outside_or_invalid_plan');
  const get=path=>read(p.source,path);
  // Exact bounded terminal-state test, not an assertion about every link in a legacy vault.
  let entry=await get(project.entry);
  if(!entry)return bad('no_entry');
  let entryLinks=links(entry.content,project.entry);
  if(nav!==project.entry&&!entryLinks.has(nav))return bad('hub_not_reachable');
  let document=await get(p.target);
  if(!document)return bad('needs_create_preview');
  let navigation=nav===project.entry?entry:await get(nav);
  if(!navigation)return bad('missing_navigation');
  const hasLink=()=>entryLinks.has(p.target)||links(navigation.content,nav).has(p.target);
  const writes=[];
  const receipt=(state,extra={})=>({state,source:p.source,project:p.project,entry:project.entry,path:p.target,...extra,writes});
  if(!same(document.content,p.after)&&document.revision!==p.base)return receipt('body_conflict');
  if(!hasLink()&&navigation.revision!==p.navBase)return receipt(same(document.content,p.after)?'navigation_pending':'navigation_conflict');
  if(!hasLink()&&(/\[\[|<a\s/i.test(navigation.content)||/\[\[|<a\s/i.test(entry.content)))return receipt('review_navigation_syntax');
  let nextNavigation;
  if(!hasLink()){
    const target=posix.relative(posix.dirname(nav),p.target).split('/').map(s=>encodeURIComponent(s).replace(/[()]/g,c=>c==='('? '%28':'%29')).join('/');
    const eol=navigation.content.includes('\r\n')?'\r\n':'\n';
    const prefix=navigation.content.endsWith(eol+eol)?'':navigation.content.endsWith(eol)?eol:eol+eol;
    nextNavigation=navigation.content+prefix+'- ['+p.label+']('+target+')'+eol;
    if(!links(nextNavigation,nav).has(p.target))return receipt('review_navigation_syntax');
  }
  // The trusted host binds a grant to the exact reviewed plan and paths. Installing this adapter or calling load grants nothing.
  // Preview is an observation, never an authorization.
  if(!grant?.(p,[p.target,nav]))return receipt('preview_only',{wouldWrite:[...(!same(document.content,p.after)?[p.target]:[]),...(!hasLink()?[nav]:[])]});
  if(!same(document.content,p.after)){
    if(!await modify(p.source,p.target,p.base,p.after))return receipt('body_conflict');
    writes.push(p.target);
  }
  if(!hasLink()){
    if(!await modify(p.source,nav,p.navBase,nextNavigation))return receipt('navigation_pending');
    writes.push(nav);
  }
  document=await get(p.target); entry=await get(project.entry); navigation=nav===project.entry?entry:await get(nav);
  if(!document||document.content!==p.after||!navigation||!entry)return receipt('needs_review');
  entryLinks=links(entry.content,project.entry);
  // Distinguish a final readback receipt from any claim of multi-file atomicity.
  if(!entryLinks.has(p.target)&&!(entryLinks.has(nav)&&links(navigation.content,nav).has(p.target)))return receipt('navigation_pending');
  return receipt('reachable',{bodyRevision:document.revision,navigationRevision:navigation.revision,entryRevision:entry.revision});
}
