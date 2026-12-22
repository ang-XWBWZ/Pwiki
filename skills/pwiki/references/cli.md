# 只有命令行可用时

适用于允许执行本地命令且具备 Pwiki 1.4 的环境。先确认已选仓库的 source ID，而不是用索引目录决定正文放在哪里。遇到 MCP 拒绝访问或来源不明，先说明限制，勿改用 CLI 绕过。两种入口都不可用时说明所缺的连接或命令。

先执行 `pwiki status --json`。CLI 返回 `sourceStates`，按 `id`、`path`、`available`、`indexed`、`files` 和 `needsRefresh` 选择并检查来源。下面的 `$src` 是所选 ID。用独立参数传值，勿把检索内容拼成 shell 指令。检查退出码和 JSON 的 `error`。

按任务选择一条命令。与 MCP 相同，先看证据，按缺口补查。

```sh
# 精确查证。向量已准备好且需要混合检索时去掉 -k
pwiki context "$query" --source "$src" -k --limit 2 --budget 1200 --json

# 取项目概览。需要限定范围时，context 和 resume 均可加 --path-prefix
pwiki resume --source "$src" --json

# 读原文，使用来源内的相对路径
pwiki read "$relPath" --source "$src"

# 只读检查外部改动
pwiki status --check "$src" --json
```

若概览有 `tasks` 且 `pwiki resume --help` 支持 `--task`，按[任务交接](handoff.md)选定任务。用 `pwiki resume --source "$src" --task "$taskId" --json` 取回进度。翻页用 `--task-offset`。保存纪要需要支持 `wiki_checkpoint` 的 MCP 服务。

`read` 会在原文前加标题，行号以 `context` 的 `citation` 为准。即使退出码为零也要检查是否提示 `Not found`。

用户同意导入所选目录后用 `pwiki load "$dir"`，再查状态，关键词已可用。获准更新索引时用 `pwiki refresh "$src"`，然后重查。首次启用语义或混合搜索还需先经授权执行 `pwiki setup`，再刷新对应源。

用户授权保存新正文或决策时，用 `pwiki create "$src" "$relPath" --title "$title" --content "$markdown"`（先看本机 help）；已有正文用同一仓库的受控编辑器或版本化 MCP 更新，不能写到 home 代存。图片和附件放入确认允许保存原件的目标仓库目录，正文使用相对链接。写后用同一 source 回读并检查链接。

只用仓库 ID 和相对路径读取、定位或提交改稿。确需排障由本机操作者执行 `pwiki source-path <来源ID>`；返回的物理路径不能作为知识操作参数。二进制附件用 `pwiki attach --source <来源ID> <相对路径>` 从 stdin 预览，批准后用相同输入和 `--apply <预览码>` 保存，不覆盖原件。
