# 本地与远程 MCP

新连接先用不带参数的 `wiki_status({})`，并查 MCP 工具列表（含输入 schema）。新版状态返回
`deployment` 和 `capabilities`；旧版以实际工具和参数为准。只发送 schema 中列出的参数。
旧远程状态含 `projectId`、`canWrite`、`indexRefresh`，且不接受 `source`；不因状态中有
`sourceId` 就传它。无法辨认时，不猜写入参数。

| 意图 | 本地 | 远程 |
| --- | --- | --- |
| 项目查证 | `wiki_context({source, query})` | `wiki_context({query})`，固定关键词 |
| 找任务 / 接续 | `wiki_context({source})` / `wiki_context({source, taskId})` | `wiki_context({})` / `wiki_context({taskId})` |
| 读原文 / 看任务历史 | `wiki_read_entry({source, path})` / `wiki_minutes({source, taskId})` | `wiki_read_entry({path})` / `wiki_minutes({taskId})` |
| 读决策 | `wiki_context({source, projectOnly:true})` | `wiki_context({projectOnly:true})`，旧网关若 schema 无该字段则按已确认的依据文件调用 `wiki_context({pathPrefix:path})` 并读取 `decisions` |
| 保存进度 | `wiki_checkpoint({source, author, ...progress})` | 仅可写连接公布此工具；`wiki_checkpoint({...progress, authorization:"user"})` |
| 保存决策 / 编辑文件 / 经验视角 | 仅在相应工具存在且本次允许时使用 | 当前不提供；可给草稿，不换通道或转存为纪要 |
| 检查刷新 | `wiki_status({source, checkChanges:true})`；显式刷新另行授权 | 查看无参状态的 `indexRefresh`；等待服务刷新或由管理员核查 |

`progress` 是任务 ID、纪要 ID、标题等字段，详见[任务交接](handoff.md)。
远程服务按连接分配项目和作者，绝不发送顶层 `source` 或 `author`，不传 `mode`，
也不传 `authorization:"policy"`。引用对象中的 `sourceId` 则必须保留，原样复制
`wiki_read_entry` 的 `reference`，它用来验证出处，不是选项目的参数。
工具存在和能力为 true 都不构成本次写入许可。
