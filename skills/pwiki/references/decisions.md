# 保存一项能被下个 Agent 复核的决策

仅在用户明确要求把已确认的项目决定存入 Pwiki 时使用。若只是想知道怎么做或起草方案，先给草稿。不要把聊天记录、临时进度、凭据或猜测存为项目约定。

先看[部署参数对照](deployments.md)。远程目前只支持读取决策：工具列表无
`wiki_remember` 时不要尝试写入或用纪要代存，可提供决定草稿。远程读取不传 `source`。

## 确认内容与依据

1. 选择一个在该项目内稳定的 `key`，例如 `offline-search`。首字符用字母或数字，后续可加短横线和下划线，最多 80 个字符。
2. 将 `decision` 写成下次能直接使用的一两句。写清适用条件、选择和已知理由，已知例外或复核条件也可写入。上限 2000 个字符。举例，“离线演示先用关键词搜索，避免现场下载模型。模型和向量就绪后再演示混合搜索。”
3. 从当前项目的 `wiki_context` 取一段支持该决定的原文。若截断影响判断，先补读。将同一条 `passages[i].citation` 完整复制给工具，保留 `sourceId`、`path`、`startLine`、`endLine` 和 `contentHash`。一项记录只接受一条引用。没有合适依据时说明缺口，不拼接引用或借无关段落保存。

## 写入与核验

读取决策时省略 `query`。若工具支持 `projectOnly`，传 `true` 跳过任务列表。CLI 支持时追加 `--project-only`。

- 新建用 `wiki_remember({key, decision, citation})`。同样的内容和引用返回 `saved: false`，表示已有相同记录。
- 用户明确要替换时，用无 `query` 的 `wiki_context({source})` 定位同项目、同 `key` 的记录。核实这次变更后，额外传入该记录的 `revision` 作为 `previousRevision`。引用文件的 `contentHash` 不能充当记录版本。待复核记录也要先取得并审阅最新引用。
- 遇到 `isError`、`DECISION_NOT_SAVED` 或版本冲突，重新读取发生变化的依据或记录。未解决前停止写入，说明变化。不要自行换键、用新版本号强行重试，或通过 `wiki_area_write` 覆盖。
- 成功后用无 `query` 的概览核对 `key`、返回的 `revision`、正文、引用和 `state`。概览截断时可用原文件的 `pathPrefix` 并调高 `limit` 和 `budget`。仍未找到时明确区分工具报告已保存与回读未确认，不重复写入。向用户简报键名、结果和依据即可。
