// Project milestone view. Historical bodies only enter the DOM after an explicit read.
import type { PwikiApiClient } from "./api-client.js";

type View = "current" | "history";
type ItemState = "open" | "done" | "cancelled";
type CloseReason = "completed" | "cancelled" | "transferred";
interface Evidence { path: string; contentHash: string; purpose?: "acceptance" | "historical"; state?: string; content?: string }
interface Item { id: string; text: string; draftText?: string; state: ItemState; evidence?: Evidence }
interface Summary { id: string; title: string; version: number; status: string; engineering?: string; createdAt?: string; updatedAt?: string; closedAt?: string; reason?: CloseReason; followupId?: string }
interface RecordView extends Summary { notes?: string; items: Item[] }
interface Hit { field?: string; itemState?: ItemState; evidenceState?: string; milestoneId: string; id?: string; itemId?: string; title: string; snippet?: string }
interface Page<T> { items: T[]; nextOffset?: number | null }
const reasons = { completed: "完成", transferred: "转交", cancelled: "取消" };
const states = { open: "未完成", done: "已完成", cancelled: "已取消" };
const evidenceStates: Record<string,string> = { verified: "已核对", review: "待复核", missing: "原文缺失", historical: "已固定的历史依据" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function button(id: string, label: string, action: () => unknown, cls = "secondary-button"): HTMLButtonElement {
  const b = el("button", label, cls);
  if (id) b.id = id;
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}
function named<T extends HTMLElement>(e: T, id: string): T { e.id = id; return e; }
function field(label: string, input: HTMLElement): HTMLLabelElement {
  const l = el("label", undefined, "ms-field");
  l.append(el("span", label), input);
  return l;
}
function input(id: string, value: string, type = "text", placeholder = ""): HTMLInputElement {
  const i = el("input");
  i.id = id; i.type = type; i.value = value; i.placeholder = placeholder;
  return i;
}
function select<K extends string>(id: string, choices: Record<K,string>, selected: K): HTMLSelectElement {
  const s = el("select"); if (id) s.id = id;
  for (const key of Object.keys(choices) as K[]) s.add(new Option(choices[key], key));
  s.value = selected; return s;
}
function timestamp(value?: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
function dayBoundary(day: string, after = false): string | undefined {
  if (!day) return undefined;
  const d = new Date(day + "T00:00:00");
  if (Number.isNaN(d.getTime())) throw new Error("日期无效。");
  if (after) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
function msg(e: unknown): string { return e instanceof Error ? e.message : "请稍后再试。"; }

async function request<T>(body: Record<string,unknown>): Promise<T> {
  const r = await fetch("/api/v1/milestones", {
    method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type":"application/json", Accept:"application/json" }, body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok || data.ok !== true) {
    const code: string = data?.error?.code ?? "";
    const messages: Record<string,string> = {
      VERSION_CONFLICT:"里程碑已被其他会话更新，请先保留草稿，再重新读取并核对。",
      EVIDENCE_CHANGED:"验收所需原文已变更或缺失。请重新核对，或改为转交或取消。",
      OPEN_ITEMS:"仍有未完成项。请处理后标为完成，或选择转交或取消。",
      ALREADY_CLOSED:"里程碑已经关闭；请在归档时间线调阅。",
      NOT_FOUND:"所选范围内没有这条记录。", UNKNOWN_SOURCE:"当前项目不可用。",
      FOLLOWUP_REQUIRED:"请选择同一项目内另一个进行中的里程碑作为后续工作。",
      SNAPSHOT_UNAVAILABLE:"已固定的证据无法完整读回。不能用当前原文代替历史。"
    };
    throw new Error([messages[code] ?? data?.error?.message,code].filter(Boolean).join(" · ") || "本机服务未返回结果");
  }
  return data.value as T;
}

export class MilestonePanel {
  private source?: string;
  private view: View = "current";
  private epoch = 0;            // Active source/view; discard responses for a previous one.
  private listSeq = 0;
  private detailSeq = 0;
  private searchSeq = 0;
  private dirty = false;
  private saving = false;
  private selected = new Set<string>();
  private pickedScope = false;
  private rows: Summary[] = [];
  private from = "";
  private to = "";
  private engineering = "";
  private timeField: "started"|"activity"|"closed" = "activity";
  private root!: HTMLElement;
  private status!: HTMLElement;
  private results!: HTMLElement;
  private detail!: HTMLElement;
  private hits!: HTMLElement;
  private query!: HTMLInputElement;
  private scopeText!: HTMLElement;
  private pendingWrite?: { key: string; id: string };
  private lastRead?: RecordView;

  constructor(private readonly host: HTMLElement, private readonly client: PwikiApiClient, private readonly canWrite: () => boolean) {
    window.addEventListener("beforeunload", e => { if (this.dirty || this.saving) { e.preventDefault(); e.returnValue = ""; } });
  }
  get editing(): boolean { return this.dirty || this.saving; }
  canLeave(): boolean {
    if (this.saving) { this.say("正在提交，请等待本次结果。"); return false; }
    return !this.dirty || confirm("未保存的里程碑草稿会丢失。仍要离开吗？");
  }
  hide(): void {
    ++this.epoch; this.host.hidden = true; this.host.replaceChildren(); this.source = undefined;
    this.dirty = false; this.saving = false; this.pendingWrite = undefined; this.lastRead = undefined;
  }
  open(source: string): void {
    this.hide(); this.source = source; this.host.hidden = false;
    this.from = ""; this.to = ""; this.engineering = ""; this.showView("current");
  }
  private say(message: string, error = false): void {
    this.status.textContent = message; this.status.classList.toggle("ms-error", error);
  }
  private showView(view: View): void {
    if (this.view !== view) {this.timeField=view==="history"?"closed":"activity"; this.from=""; this.to=""; this.engineering="";}
    ++this.epoch; this.view = view; this.dirty = false; this.lastRead = undefined; this.pendingWrite = undefined;
    this.selected.clear(); this.pickedScope=false; this.rows = [];
    const archive = view === "history";
    this.root = el("div", undefined,"ms-root"); this.host.replaceChildren(this.root);
    const top = el("header",undefined,"ms-top");
    const heading = el("div"); heading.append(el("span","项目工作台","console-kicker"), el("h2","里程碑"));
    const add = button("ms-new","新建里程碑", () => { if (!this.canLeave()) return; if (this.view!=="current") this.showView("current"); this.editor(); });
    top.append(heading);
    if (this.canWrite()) top.append(add);
    const nav = el("div",undefined,"ms-nav"); nav.setAttribute("aria-label","里程碑视图");
    for (const [k,t] of [["current","继续工作"],["history","归档时间线"]] as const) {
      const b=button("ms-"+k,t,()=>{if(k!==this.view && this.canLeave()) this.showView(k);},"ms-tab");
      b.setAttribute("aria-pressed",String(k===view)); nav.append(b);
    }
    this.status = named(el("p",undefined,"console-status"),"ms-status"); this.status.setAttribute("role","status");
    const info = el("p",archive ? "按关闭时间回顾。列表只显示摘要；点开后才读取该次归档。" : "这里只显示未关闭的工作。任选一项继续，归档不会混入当前结果。","console-hint");
    const columns = el("div",undefined,"ms-columns");
    const left = el("div",undefined,"ms-list-column");
    const dates = el("form",undefined,"ms-filters");
    const eng = input("ms-filter-engineering",this.engineering,"text","可选"); dates.append(field("工程",eng));
    const time = select("ms-time-field",{started:"开始",activity:"最近活动",closed:"关闭"},this.timeField);
    if(!archive)time.querySelector('option[value="closed"]')?.remove();
    dates.append(field("时间类型",time));
    const f=input("ms-from",this.from,"date"), t=input("ms-to",this.to,"date");
    dates.append(field("日期从",f),field("至（含）",t));
    const apply=button("ms-apply","筛选",()=>{}); apply.type="submit"; dates.append(apply);
    dates.onsubmit = e => {e.preventDefault();
      if (f.value && t.value && f.value>t.value) {this.say("结束日期不能早于开始日期。",true);return;}
      if (!this.canLeave()) return;
      this.from=f.value;this.to=t.value;this.engineering=eng.value.trim(); this.timeField=time.value as typeof this.timeField; this.showView(view);
    };
    this.results=named(el("div",undefined,"ms-list"),"ms-results");
    this.scopeText=el("p",undefined,"console-hint");
    this.query=input("ms-query","","search","输入关键词"); this.query.setAttribute("aria-label","里程碑关键词");this.query.oninput=()=>this.clearHits();
    const searchForm=el("form",undefined,"ms-search-line");
    const go=button("ms-search","检索",()=>{});go.type="submit";
    searchForm.append(this.query,go);searchForm.onsubmit=e=>{e.preventDefault();void this.search();};
    this.hits=named(el("div",undefined,"ms-hits"),"ms-hits");
    this.detail=named(el("div",undefined,"ms-detail"),"ms-detail");this.placeholder();
    left.append(dates,this.results,this.scopeText,searchForm,this.hits);
    columns.append(left,this.detail);
    this.root.append(top,nav,info,this.status,columns);
    this.scope(); void this.list();
  }

  private placeholder(): void {
    this.detail.replaceChildren(el("p",this.view==="history" ? "选择要调阅的里程碑；历史不会自动载入。" : this.canWrite() ? "选择一项继续工作，或新建里程碑。" : "选择一项查看。本机工作台为只读。","ms-blank"));
  }
  private scope(): void {
    let text=this.pickedScope ? "检索范围：所选 "+this.selected.size+" 个里程碑" : this.view==="history" ? "先勾选要检索的归档，不会自动扩大范围。" : "检索范围：当前项目的未关闭里程碑";
    if (this.engineering || this.from || this.to) text += " · 应用列表筛选";
    this.scopeText.textContent=text;
    if(this.view==="current" && this.pickedScope)this.scopeText.append(button("ms-reset-scope","改查全部当前范围",()=>{
      this.pickedScope=false;this.selected.clear();
      this.results.querySelectorAll<HTMLInputElement>("[data-ms-scope]").forEach(c=>c.checked=false);this.scope();this.clearHits();
    },"ms-reset-scope"));
  }
  private async list(offset=0): Promise<void> {
    const epoch=this.epoch, seq=++this.listSeq;
    this.say("正在读取里程碑…");
    try {
      const page=await request<Page<Summary>>({op:"list",sourceId:this.source,view:this.view,
        engineering:this.engineering||undefined,from:dayBoundary(this.from),to:dayBoundary(this.to,true),timeField:this.timeField,offset});
      if (epoch!==this.epoch || seq!==this.listSeq) return;
      this.rows=offset ? [...this.rows,...page.items] : page.items;
      this.results.replaceChildren();
      for(const row of this.rows) {
        const wrap=el("div",undefined,"ms-row");
        const check=el("input");check.type="checkbox";check.dataset.msScope=row.id;check.checked=this.selected.has(row.id);
        check.setAttribute("aria-label","在此里程碑内检索："+row.title);
        check.onchange=()=>{this.pickedScope=true;check.checked?this.selected.add(row.id):this.selected.delete(row.id);this.scope();this.clearHits();};
        const open=button("",row.title,()=>{if(this.canLeave())void this.read(row.id);},"ms-open");open.dataset.msOpen=row.id;
        const date=timestamp(this.timeField==="started"?row.createdAt:this.timeField==="closed"?row.closedAt:row.updatedAt);
        const meta=el("small",[row.engineering,date].filter(Boolean).join(" · "));
        wrap.append(check,open,meta);this.results.append(wrap);
      }
      if (!this.rows.length) this.results.append(el("p",this.view==="history"?"这一范围还没有归档。":"这一范围还没有进行中的里程碑。","console-hint"));
      if (page.nextOffset!=null && page.nextOffset>offset) this.results.append(button("ms-next","再读一页",()=>void this.list(page.nextOffset!)));
      this.say("已列出 "+this.rows.length+" 项"+(page.nextOffset!=null?"，还有下一页。":"。"));
    } catch(e){if(epoch===this.epoch && seq===this.listSeq)this.say("无法读取列表："+msg(e),true);}
  }
  private clearHits():void {++this.searchSeq;this.hits.replaceChildren();}
  private async search(offset=0):Promise<void>{
    const q=this.query.value.trim();if(!offset)this.clearHits();
    if(!q){this.say("请输入关键词。",true);return;}
    if(!this.pickedScope && this.view==="history"){
      this.say("勾选需要检索的里程碑后再查。不会扩大到整个项目。",true);return;
    }
    const epoch=this.epoch, seq=++this.searchSeq;
    const ids=this.pickedScope?[...this.selected]:undefined;
    this.say("正在所选范围内检索…");
    try{
      const page=await request<Page<Hit>>({op:"search",sourceId:this.source,view:this.view,q,ids,engineering:this.engineering||undefined,from:dayBoundary(this.from),to:dayBoundary(this.to,true),timeField:this.timeField,offset});
      if(epoch!==this.epoch||seq!==this.searchSeq)return;
      if(!offset)this.hits.replaceChildren();else this.hits.querySelector("#ms-more-hits")?.remove();
      for(const h of page.items){
        const id=h.milestoneId || h.id;if(!id)continue;
        const row=el("div",undefined,"ms-hit");
        row.append(button("",h.title||id,()=>{if(this.canLeave())void this.read(id);},"ms-open"));
        const fields:Record<string,string>={title:"标题",notes:"工作记录",item:"工作项",evidence:"引用原文"};
        row.append(el("small",[this.view==="history"?"归档":"当前",h.field?fields[h.field]||h.field:"",h.itemState?states[h.itemState]:"",h.evidenceState?evidenceStates[h.evidenceState]||h.evidenceState:""].filter(Boolean).join(" · "),"console-reference"));
        if(h.snippet)row.append(el("p",h.snippet));this.hits.append(row);
      }
      if(page.nextOffset!=null && page.nextOffset>offset)this.hits.append(button("ms-more-hits","更多匹配",()=>void this.search(page.nextOffset!)));
      this.say(offset || page.items.length ? "已显示 "+(offset+page.items.length)+" 条"+(page.nextOffset!=null?"（部分结果）。":"。") : "所选范围没有匹配项，未扩大范围。");
    }catch(e){if(epoch===this.epoch&&seq===this.searchSeq)this.say("检索失败："+msg(e),true);}
  }
  private async read(id:string):Promise<void>{
    const epoch=this.epoch,seq=++this.detailSeq;
    this.pendingWrite=undefined;this.lastRead=undefined;this.dirty=false;this.detail.replaceChildren();this.say("正在读取详情…");
    try{
      const r=await request<RecordView>({op:"read",sourceId:this.source,view:this.view,id});
      if(epoch!==this.epoch||seq!==this.detailSeq)return;
      if(r.id!==id)throw new Error("返回的里程碑不匹配。");
      this.lastRead=r;this.display(r);this.say(this.view==="history"?"正在查看关闭时的记录；不会更改当前任务。":"已打开进行中的里程碑。");
    }catch(e){if(epoch===this.epoch&&seq===this.detailSeq)this.say("无法读取详情："+msg(e),true);}
  }
  private display(r:RecordView):void{
    this.detail.replaceChildren();
    const historical=this.view==="history"; const name=el("h3",r.title);
    this.detail.append(el("span",historical?"历史快照 · 只读":"当前工作","console-kicker"),name,
      el("p",[r.engineering,"版本 "+r.version,r.id].filter(Boolean).join(" · "),"console-reference"));
    if(r.closedAt)this.detail.append(el("p",[r.reason?reasons[r.reason]:"已关闭",timestamp(r.closedAt),r.followupId?"后续："+r.followupId:""].filter(Boolean).join(" · "),"console-reference"));
    this.detail.append(el("h4","工作记录"),el("pre",r.notes||"尚无记录。","ms-notes"));
    const items=el("ul",undefined,"console-list");
    for(const i of r.items??[]){
      const li=el("li",undefined,"console-item");
      li.append(el("span",states[i.state]||i.state,"console-badge"),el("p",i.text || "依据待复核，此项不作为当前事实。","ms-notes"));
      if(i.evidence){
        const ev=i.evidence,d=el("details",undefined,"console-citation");
        d.append(el("summary",[ev.path,ev.state?evidenceStates[ev.state]||ev.state:"引用"].join(" · ")),el("p",ev.contentHash,"console-hash"));
        if(ev.content!==undefined)d.append(el("pre",ev.content));
        li.append(d);
      }
      items.append(li);
    }
    this.detail.append(el("h4","工作项与依据"),items);
    if(!r.items?.length)items.append(el("li","尚无工作项。","console-hint"));
    if(historical || !this.canWrite())return;
    const actions=el("div",undefined,"ms-actions");actions.append(button("ms-edit","编辑记录",()=>void this.readDraft(r)));
    const closeBox=el("div",undefined,"ms-close-box");
    closeBox.append(el("h4","关闭并归档"));
    const why=select("ms-close-reason",reasons,"completed"),
      follow=named(el("select"),"ms-followup"),target=field("转交至",follow);
    follow.add(new Option("选择后续里程碑",""));
    const more=button("ms-more-followups","更多后续里程碑",()=>void targets(next||0));
    const targetHint=el("span",undefined,"console-hint");target.append(targetHint,more);
    let next:number|null=null,loading=false,loaded=false;
    const targets=async(offset:number)=>{
      if(loading)return;loading=true;more.disabled=true;
      try{
        const p=await request<Page<Summary>>({op:"list",sourceId:this.source,view:"current",offset});
        if(!this.detail.contains(follow))return;
        for(const candidate of p.items)if(candidate.id!==r.id)follow.add(new Option(candidate.title+" · "+(candidate.engineering||candidate.id),candidate.id));
        loaded=true;next=p.nextOffset??null;more.hidden=next===null;
        targetHint.textContent=follow.options.length===1 && next===null?"没有其他进行中的里程碑。先新建后续工作，或选择其他关闭原因。":"";
      }catch(e){if(this.detail.contains(follow)){targetHint.textContent="加载失败："+msg(e);more.hidden=false;}}
      finally{loading=false;more.disabled=false;}
    };
    target.hidden=true;more.hidden=true;
    why.onchange=()=>{target.hidden=why.value!=="transferred";if(!target.hidden&&!loaded)void targets(0);};
    const close=button("ms-close","确认关闭并归档",()=>{
      const reason=why.value as CloseReason;
      if(reason==="transferred" && !follow.value.trim()){this.say("请选择一个进行中的后续里程碑。",true);return;}
      if(!confirm("将「"+r.title+"」标记为"+reasons[reason]+"并归档？原记录将固定，之后仍可在时间线调阅。"))return;
      void this.write({op:"close",id:r.id,expectedVersion:r.version,reason,followupId:reason==="transferred"?follow.value.trim():undefined},true);
    });
    closeBox.append(el("p","归档保留完整记录。未完成可以转交或取消，不必标为完成。","console-hint"),field("关闭原因",why),target,close);
    this.detail.append(actions,closeBox);
  }
  private async readDraft(r:RecordView):Promise<void> {
    const epoch=this.epoch,seq=++this.detailSeq;
    this.say("正在读取可编辑记录…");
    try{
      const draft=await request<RecordView>({op:"read",view:"current",sourceId:this.source,id:r.id,edit:true});
      if(epoch!==this.epoch||seq!==this.detailSeq)return;
      if(draft.id!==r.id)throw new Error("返回的里程碑不匹配。");
      this.editor(draft);
      this.say(draft.items?.some(i=>i.draftText)?"含待复核工作项。草稿不是现行依据。":"正在编辑当前里程碑。");
    }catch(e){if(epoch===this.epoch&&seq===this.detailSeq)this.say("无法读取可编辑记录："+msg(e),true);}
  }
  private editor(r?:RecordView):void{
    ++this.detailSeq; this.dirty=false; this.pendingWrite=undefined;
    const draftId=r?.id||crypto.randomUUID();
    if(r?.items.some(i=>!(i.draftText ?? i.text)?.trim())){
      this.say("部分工作项待复核，记录未完整载入。为避免覆盖，不能用这个视图编辑。",true);return;
    }
    const form=el("form",undefined,"ms-editor");
    this.detail.replaceChildren(el("span",r?"修改当前工作":"新工作","console-kicker"),el("h3",r?"编辑里程碑":"新建里程碑"),form);
    const title=input("ms-title",r?.title||"","text","这轮工作要交付什么？"),eng=input("ms-engineering",r?.engineering||"","text","可选");
    title.required=true;
    const notes=named(el("textarea"),"ms-notes"); notes.value=r?.notes||"";notes.rows=5;notes.placeholder="直接写 Markdown：记录决定、进度和下一步。";
    form.append(field("里程碑名称",title),field("所属工程",eng),field("工作记录 · Markdown",notes));
    const list=el("div",undefined,"ms-items");
    const collect=new Map<HTMLElement,()=>Item>();
    const appendItem=(item?:Item)=>{
      const id=item?.id||crypto.randomUUID(), card=el("fieldset",undefined,"ms-item-form");
      const text=el("textarea");text.dataset.msItemText="";text.rows=2;text.required=true;
      text.value=item?.draftText??item?.text??"";text.placeholder="待办事项或待验证的结论";
      const state=select("",states,item?.state||"open");state.dataset.msItemState="";
      const details=el("details",undefined,"ms-cite-form");
      const citationHeading=el("summary",item?.evidence?"已关联依据 · 查看或更改":"关联项目原文（可选）");details.append(citationHeading);
      const path=input("",item?.evidence?.path||"","text","例如 docs/policy.md"), mirror=el("p",item?.evidence?"已固定 "+item.evidence.contentHash:"尚未固定原文。","console-hash");
      path.dataset.msEvidencePath="";
      const purpose=select("",{acceptance:"当前验收所需",historical:"仅作历史记录"},item?.evidence?.purpose||"acceptance");
      purpose.dataset.msEvidencePurpose="";
      let evidence=item?.evidence?{path:item.evidence.path,contentHash:item.evidence.contentHash,purpose:item.evidence.purpose}:undefined;
      const pair=el("div",undefined,"ms-actions");
      const pin=button("","核对并固定原文",async()=>{
        const pathAtStart=path.value.trim(), source=this.source, epoch=this.epoch;
        if(!source||!pathAtStart){this.say("先输入该项目内的 Markdown 路径。",true);return;}
        pin.disabled=true;
        try{
          const found=await this.client.entry(source,pathAtStart);
          if(epoch!==this.epoch||source!==this.source||!card.isConnected||path.value.trim()!==pathAtStart)return;
          if(!found.ok||!found.value||found.value.sourceId!==source||!found.value.contentHash || found.value.relPath!==pathAtStart){
            this.say("没有找到该项目内的准确路径，未改动已固定的依据。",true);return;
          }
          evidence={path:found.value.relPath,contentHash:found.value.contentHash,purpose:purpose.value as Evidence["purpose"]};
          path.value=evidence.path;mirror.textContent="已固定 "+evidence.contentHash;citationHeading.textContent="已关联依据 · 查看或更改";
          this.dirty=true;this.say("已核对当前原文。保存里程碑后，这个版本会随工作记录保留。");
        }finally{pin.disabled=false;}
      });
      pin.dataset.msPin="";
      const detach=button("","解除关联",()=>{evidence=undefined;path.value="";mirror.textContent="未关联原文。";citationHeading.textContent="关联项目原文（可选）";this.dirty=true;});
      pair.append(pin,detach);details.append(field("项目内 Markdown 路径",path),field("证据用途",purpose),pair,mirror);
      const remove=button("","移除这项",()=>{collect.delete(card);card.remove();this.dirty=true;});
      card.append(el("legend",item?.draftText?"待复核工作项 · 仅草稿":"工作项"),field("条目内容",text),field("状态",state),details,remove);
      collect.set(card,()=>{
        if ((evidence?.path??"")!==path.value.trim()) throw new Error("有原文路径尚未核对。请先固定原文，或解除关联。");
        if(pin.disabled)throw new Error("正在核对原文，请稍后保存。");
        return {id,text:text.value.trim(),state:state.value as ItemState,...(evidence?{evidence:{path:evidence.path,contentHash:evidence.contentHash,purpose:purpose.value as Evidence["purpose"]}}:{})};
      });
      list.append(card);
    };
    for(const item of r?.items||[])appendItem(item);
    const add=button("ms-add-item","添加工作项",()=>{appendItem();this.dirty=true;list.lastElementChild?.querySelector("textarea")?.focus();});
    const save=button("ms-save",r?"保存修改":"保存里程碑",()=>{},"primary-button");save.type="submit";
    const back=button("ms-cancel","放弃编辑",()=>{
      if(!this.canLeave())return; this.dirty=false;++this.detailSeq;
      this.lastRead?this.display(this.lastRead):this.placeholder();this.say("已退出编辑。");
    });
    const actions=el("div",undefined,"ms-actions");actions.append(save,back);
    form.append(list,add,actions);
    form.addEventListener("input",()=>{this.dirty=true;});
    form.addEventListener("change",()=>{this.dirty=true;});
    form.onsubmit=e=>{e.preventDefault();
      try{
        if(!title.value.trim())throw new Error("请填写里程碑名称。");
        const items=Array.from(collect.values(),f=>f());
        if(items.some(i=>!i.text))throw new Error("请填写工作项内容。");
        void this.write({op:"save",id:draftId,title:title.value.trim(),engineering:eng.value.trim()||undefined,notes:notes.value,items,expectedVersion:r?.version??0},false);
      }catch(err){this.say(msg(err),true);}
    };
    title.focus();
  }
  private async write(body:Record<string,unknown>,close:boolean):Promise<void>{
    if(this.saving)return;
    const epoch=this.epoch, source=this.source, key=JSON.stringify([source,body]);
    if(this.pendingWrite?.key!==key)this.pendingWrite={key,id:crypto.randomUUID()};
    const requestId=this.pendingWrite.id;this.saving=true;this.root.inert=true;
    this.say(close?"正在关闭并保存归档…":"正在保存工作记录…");
    try {
      await request({...body,sourceId:source,requestId});
      if(this.epoch!==epoch)return;
      this.root.inert=false;this.saving=false;this.dirty=false;this.pendingWrite=undefined;
      if(close){this.showView("current");this.say("已关闭并归档；可以到归档时间线调阅。");}
      else{if(this.view!=="current")this.showView("current");else void this.list(); await this.read(body.id as string);}
    }catch(e){
      if(this.epoch!==epoch)return;
      this.root.inert=false; this.saving=false;
      this.say((close?"未确认归档成功，当前记录仍在。":"未确认保存成功，草稿已保留。")+msg(e),true);
    }
  }
}
