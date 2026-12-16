# 只有命令行可用时

适用于允许执行本地命令且具备 Pwiki 1.4 的环境。先确认使用目标项目的 `WIKI_HOME`。遇到 MCP 拒绝访问或来源不明，先说明限制，勿改用 CLI 绕过。两种入口都不可用时说明所缺的连接或命令。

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

仅在满足[保存决策](decisions.md)的条件后，取同一条 `citation` 的字段作为参数，`$src` 和 `$relPath` 分别取其 `sourceId` 和 `path`。新建使用下列命令，获准替换才追加 `--previous-revision "$revision"`，其中版本来自原决策。用 `resume` 核验。

```sh
pwiki remember "$key" "$decision" --source "$src" --path "$relPath" \
  --lines "$startLine-$endLine" --hash "$contentHash"
```
