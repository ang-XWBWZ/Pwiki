# 任务交接

先确认 `wiki_status` 选中的项目。查看宿主提供的工具。旧版只有决策和文件入口时，用这些线索核对现状，不能据此声称已恢复进度。没有 `wiki_checkpoint` 就提供纪要草稿，不用决策或领域文件代存。

远程参数见[部署参数对照](deployments.md)。下列 `source` 为本地参数，远程省略。

## 接手

1. `wiki_context({source})` 返回 `tasks` 候选摘要。若有 `nextTaskOffset`，用 `taskOffset` 补齐可能的候选。只在用户要找已结束的任务时传 `includeClosed: true`。需要查决策且 schema 支持时单独传 `projectOnly: true`。
2. 按用户意图选择。比如“继续复测导入”同时匹配 Markdown 和 PDF，就询问“继续 Markdown 导入还是 PDF 导入？”。不要先执行某一项。唯一匹配后调用 `wiki_context({source, taskId})`。不要同时传 `query` 或 `pathPrefix`。
3. 看 `checkpoint.status` 和 `state`。已撤销的记录不可沿用。文件变化或不可用时先复核原件。会话自述或缺版本的引用标为 `unverified`。文件未变也不能证明历史测试至今仍通过。
4. 依次核对已验证结果、待验证项、待用户决定项和下一步。若 `truncated`，增加预算再判断。只有追溯历史时才用 `wiki_minutes`。不要将旧记录当作当前进度。目标清楚时继续用户的工作。

## 留下进度

先把可交付的结果和证据放到选定仓库，里程碑链接正文。以下旧任务快照是本机交接元数据，只在明确需要这一层时使用，不能替代仓库。

仅在用户要求保存时传 `authorization: "user"`。仅本地已获授权且宿主显式启用自动记录时才用 `"policy"`。不保存密码、密钥或整段聊天。长期决定另按[保存决策](decisions.md)处理。

- 调用 `wiki_checkpoint`。填写稳定的 `taskId`、此次唯一的 `id`、`title` 和授权方式。本地另传 `source`、`author`；远程两者由服务绑定，不作为参数。用短 ID，首字符用字母或数字，后续可加短横线和下划线。
- 新增一条完整纪要。把可核实结果写入 `verified`，推测写入 `unverified`，未批准的建议写入 `pendingDecision`，下一步写入 `next`。文件依据从同项目 `wiki_read_entry` 原样复制 `reference` 放入 `references` 数组。无文件可省略。
- 更新或纠错须传当前 `checkpoint.id` 作为 `previousId`，并使用新 ID。显式填写任务状态。撤销用 `status: "retracted"`，只传元数据和 `previousId`。重试原请求复用原 ID。遇到版本冲突先重读，不自动覆盖。
- 按任务回读核对。若已有更新记录，用 `wiki_minutes` 确认自己的记录。修改、改标题或移动原文件另需授权。若工具要求 `previousRevision`，复制刚读到的文件 `revision`，冲突后重新核对。
