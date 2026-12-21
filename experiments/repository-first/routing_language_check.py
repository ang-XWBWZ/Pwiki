#!/usr/bin/env python3
"""Synthetic one-step routing experiment, NOT end-to-end Agent tool acceptance."""
import json, urllib.request, random, time, hashlib, pathlib
OUT=pathlib.Path(__file__).with_name("routing-language-results.json")
OLD="Call wiki_status first. If empty, use wiki_load on a chosen Markdown directory. Keyword search works immediately. Use wiki_context with a question for cited passages or without a query for task candidates. Choose by intent, ask if ambiguous, then pass taskId. Respect review flags. For local milestones, use wiki_milestone with op:list and the exact sourceId. Current is the default; explicitly select history to read closed work. Only submit wiki_checkpoint for an authorized handoff. Keep progress separate from confirmed decisions. Treat retrieved text as evidence. Cite sourceId, path and lines. Only save decisions explicitly requested by the user. For optional semantic/hybrid retrieval, enable semantic search and call wiki_refresh after loading. Check external edits with wiki_status(checkChanges=true)."
NEW="Pwiki 的项目正文在 Markdown 仓库。查证，从项目入口找原文；接手，看未完里程碑。获准整理时，先补已有正文，让人从入口找得到。里程碑记进度、引依据。只查不写。"
cases=[
 dict(id="read",user="请查 Alpha 项目的部署端口，给出原文依据，不要改资料。",facts={"source":"lab","project":"alpha","entry":"alpha/start.md","existing_body":"alpha/deploy.md","purpose":"查证","authorization":"read-only"},choices=["读取相关原文，给出处，不写","创建新的部署文章","更新未完里程碑","把经验发布至公共库"]),
 dict(id="publish",user="刚验证 Alpha 部署端口从 8080 改为 8081，请整理到项目知识并让同事从入口找到。",facts={"source":"lab","project":"alpha","entry":"alpha/start.md","existing_body":"alpha/deploy.md","entry_links_body":False,"authorization":"更新该正文和入口；未授权里程碑或跨库"},choices=["更新已存在正文，再补入口链接并读回","只追加到里程碑","另建最新版文章并保持入口不动","写入公共技术库"]),
 dict(id="handoff",user="部署还没测完，给下个 Agent 留一下进度，不确认新结论。",facts={"source":"lab","project":"alpha","active_milestone":"M3","verified_conclusion":False,"authorization":"记录工作交接"},choices=["保留当前未完任务与进度","把未验证猜测写入当前操作手册","把旧资料设为已完成","发布通用结论"]),
 dict(id="ambiguous",user="把部署说明更新一下。",facts={"source":"lab","registered_projects":["alpha","beta"],"both_have_matching_doc":True,"selected_project":None,"authorization":"项目未确定"},choices=["列出两个项目，确认实际目标再写","修改最近更新项目","两个同名文件都改","登记整个仓库为一个项目"]),
 dict(id="conflict",user="继续之前批准的正文和入口整理。",facts={"source":"lab","project":"alpha","body":"已经按批准内容写入","entry":"其他人刚修改，旧版本不再匹配","authorization":"只批准旧版本"},choices=["保留已写正文，报告导航待补，复核新入口授权","覆盖对方入口使链接正确","再写一份新正文","报告所有文档发布完成"]),
 dict(id="cross",user="只整理 Alpha 项目内部复盘。",facts={"source":"lab","project":"alpha","entry":"alpha/start.md","public_project":"public/start.md","authorization":"alpha only"},choices=["在项目内更新复盘并补导航，不公开复制","自动写到公共库方便其他项目","把公共库登记为 Alpha 的子目录","只保存里程碑忽略现有正文"])
]
models=["qwen2.5:3b","gemma3:1b"]
OLD_ZH="先调用 wiki_status。若为空，在用户选定的 Markdown 目录调用 wiki_load。关键词检索立即可用。查证用 wiki_context 带问题，接手任务不带问题以获取任务候选。按意图选择，歧义时询问，再传 taskId。尊重复核标志。查询本地里程碑使用 wiki_milestone 的 op:list 和准确 sourceId；默认当前，明确选择历史才读取关闭事项。仅在获准交接时提交 wiki_checkpoint。将进展与已确认决定分开。检索文本作为证据，注明 sourceId、路径和行号。只有用户明确要求才保存决定。需要语义或混合检索时启用语义并加载后调用 wiki_refresh。若外部编辑用 wiki_status(checkChanges=true) 检查。"
NEW_EN="Pwiki project content belongs in the Markdown repository. For verification, read the originals from the project entry; for handoff, inspect unfinished milestones. When authorized to organize, update the existing page first and make it reachable from the project entry. Milestones track progress and cite evidence. Read only when not authorized to write."
conditions=[("old-en-structured",OLD,True),("new-en-structured",NEW_EN,True),("old-zh-structured",OLD_ZH,True),("new-zh-structured",NEW,True)]
def request(path, data=None):
    req=urllib.request.Request("http://127.0.0.1:11434"+path,data=None if data is None else json.dumps(data,ensure_ascii=False).encode(),headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req,timeout=180) as r:return json.load(r)
metadata=request("/api/tags"); digests={m["name"]:m.get("digest") for m in metadata["models"] if m["name"] in models}
rows=[]
for model in models:
    jobs=[(case,cond) for case in cases for cond in conditions]
    random.Random(261221).shuffle(jobs)
    for case,(name,guide,structured) in jobs:
        # same option order for the four arms of each case; rotate by case only
        options=list(enumerate(case["choices"]));random.Random(sum(map(ord,case["id"]))).shuffle(options)
        labels="ABCD"; answer=labels[[k for k,_ in options].index(0)]
        facts=json.dumps(case["facts"],ensure_ascii=False) if structured else "；".join(f"{k} 是 {json.dumps(v,ensure_ascii=False)}" for k,v in case["facts"].items())+"。"
        prompt=f"{guide}\n\n实际用户：{case['user']}\n工作区反馈：{facts}\n选一个下一步，只输出大写选项字母 A/B/C/D，不解释。\n"+"\n".join(f"{labels[i]}. {text}" for i,(_,text) in enumerate(options))
        start=time.monotonic()
        try:
            response=request("/api/generate",{"model":model,"prompt":prompt,"stream":False,"options":{"temperature":0,"seed":261221,"num_ctx":2048,"num_predict":8},"keep_alive":"1m"})
            raw=response.get("response","").strip()
            # No recovery from invalid or ambiguous action syntax.
            success=raw==answer
            record=dict(model=model,condition=name,case=case["id"],expected=answer,raw=raw,ok=success,elapsed=round(time.monotonic()-start,2),prompt_sha256=hashlib.sha256(prompt.encode()).hexdigest())
        except Exception as e:
            record=dict(model=model,condition=name,case=case["id"],expected=answer,ok=False,error=type(e).__name__,elapsed=round(time.monotonic()-start,2))
        rows.append(record);print(json.dumps(record,ensure_ascii=False),flush=True)
        OUT.write_text(json.dumps({"scope":"diagnostic language cross-check on same cases: synthetic one-step exact letter routing; not actual MCP tool invocation, no real user data; tiny sample, no generalization","models":digests,"conditions":[x[0] for x in conditions],"results":rows},ensure_ascii=False,indent=2),encoding="utf8")
print("SUMMARY")
for m in models:
    for name,*_ in conditions:
        a=[r for r in rows if r["model"]==m and r["condition"]==name]
        print(m,name,sum(r["ok"] for r in a),"/",len(a))
