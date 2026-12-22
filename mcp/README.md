# @llangtop/pwiki-mcp

Pwiki 为支持 stdio MCP 的客户端提供本地检索、任务交接、项目决策和引用复核。需要 Node.js 22 或更高版本。1.6.0 提供本机里程碑和归档检索；经验视角仍默认关闭。

默认 Agent 连接对仓库只读。用来源 ID 和仓库相对路径。状态不回显宿主磁盘路径；本机管理员可单独执行 `pwiki source-path <source-id>`。登记仓库要由本机管理员执行 `pwiki load <directory>`。正常工具列表不含仓库写入；客户端自报已授权不能打开权限。具体写入、附件和迁移见[仓库操作规范](../docs/repository-content.md)。

## 安装

```bash
npm install -g @llangtop/pwiki-cli@1.6.0 @llangtop/pwiki-mcp@1.6.0
pwiki connect "/absolute/path/to/notes"
```

## 连接 Agent

进入仓库根目录且已构建源码时，也可以直接使用下面的命令。

```bash
node cli/dist/index.js connect "/absolute/path/to/notes"
```

把输出中的 `pwiki` 合并到客户端的 `mcpServers`。命令使用绝对路径，桌面客户端无需继承终端的 PATH。命令本身不加载目录，也不复制 LLM 密钥。若客户端能从 PATH 找到全局安装的 `pwiki-mcp`，也可手动配置。

```json
{
  "mcpServers": {
    "pwiki": {
      "command": "pwiki-mcp",
      "env": {
        "WIKI_HOME": "/absolute/path/to/wiki-data",
        "WIKI_SOURCE": "/absolute/path/to/notes"
      }
    }
  }
}
```

- `WIKI_HOME` 存放索引、配置与兼容记录，不是仓库正文和附件的保存位置。默认使用 `~/.pwiki`。需要独立数据时使用不同的目录。
- `WIKI_SOURCE` 可选，必须是已选定的绝对目录。连接时比较 Markdown 正文哈希，首次构建关键词索引，重连时只更新变动的文档。不会在连接时生成向量。它为查询和刷新提供默认值，显式传入其他已注册的 source 仍然有效。
- 未设置默认目录时，服务不会扫描客户端工作目录。首次调用 `wiki_status` 查看下一步。若为空，调用 `wiki_load` 后立即可以用关键词查询。语义和混合检索还需要 `wiki_enable_semantic` 和 `wiki_refresh`。外部编辑后也要刷新。
- 有多个源且没有默认值时，先从 `wiki_status` 选择一个 ID 传给 `wiki_context`。普通 `wiki_search` 保留跨源查找能力。
- 支持结构化结果的客户端读取 `structuredContent`。文本客户端可以读取 `content`。工具失败时请检查 `isError` 和下一步提示。

### 同一仓库中的多个项目

不要为同一仓库的子目录重复加载。在仓库根目录放置 `pwiki.projects.json`，例如 `{"version":1,"projects":[{"id":"alpha","root":"manuals/alpha","entry":"manuals/alpha/start.md"}]}`。只用仓库相对路径，不存机器路径或 sourceId。仓库声明优先；只有缺少文件时才读取旧的 `PWIKI_PROJECT_MAP` 或 Unix 的私有 `WIKI_HOME/projects.json`。坏的仓库声明不会回退。用 `wiki_status({source,discoverProjects:true})` 列入口，再传 `projectId` 选择；`wiki_context({source,projectId})` 读取入口，`pathPrefix` 可指定项目内的一篇 Markdown，`query` 只查该篇。项目模式不接收旧任务或决策筛选参数。入口登记不授予权限。

本包另带受信操作员命令 `pwiki-curate --help`（Linux）。它默认预览，只整理已登记项目的已有正文及必要导航；不会注册为 MCP 写工具。读资料或加载仓库均不意味着获准写入。

### 离线变更与会话内编辑

`wiki_status` 的 `onConnect` 汇总本次连接时同步的变动。要在会话中只读检查指定目录，传入 `{"source":"<ID>","checkChanges":true}`。返回的 `changes` 包含新增、修改、移除和未变化的数量，并列出最多 20 个变动路径。`omitted` 表示省略的条数。移除或改名不会在其他项目中寻找同名文件。

调用 `wiki_refresh` 应用变动并补齐已启用的向量。更换词典或分词器后，传入 `{"source":"<ID>","full":true}` 重建关键词索引。没有默认目录也没有指定 source 时，刷新会作用于所有已加载目录。

## 返回项目

调用 `wiki_context` 并传入 `{"query":"如何校验写入结果"}`，从 `passages` 选出支持结论的原文。默认最多返回 5 段原文和 5 个决策，`budget` 限制原文与决策正文的合计 UTF-16 长度，默认 3000，不含元数据。检查 `truncated` 与 `refresh`。需要完整原文时按 source ID 和 path 读取。

长期决策先写进仓库 Markdown；如用户另行要求保存兼容回执，再调用 `wiki_remember`，传入短名称 `key`、包含原因的 `decision` 以及原样复制的 `passages[i].citation`。回执保存为仓库内 `.pwiki/decisions/` 下的 Markdown 文件。再次调用 `wiki_context`，省略 query，传 `projectOnly: true` 查看决策。有 query 时只显示命中文档关联的记录。

| 状态 | 含义 |
| --- | --- |
| `unchanged` | 整份引用文件的文本哈希未变。仍需判断原有结论是否适用。 |
| `review` | 引用发生变化。服务只返回定位信息，隐藏原结论。 |
| `unavailable` | 来源不可用或文件已移走。不会自动切换到同名文件。 |

刷新后重新检查证据，确认替换时再传入新 citation 和旧记录的 `revision` 作为 `previousRevision`。校验覆盖单份 Markdown 文本。其他文档更新或现实情况变化需要人来判断。领域文件是供核查的资料，不能授予操作权限。

## 本机里程碑（1.6.0）

1. 用 `wiki_status` 确认工具和准确的 `sourceId`。对 `wiki_milestone` 传 `{"op":"list","sourceId":"<ID>"}` 列当前里程碑，再用 `op: "read"` 加选定的 `id` 继续。
2. 回顾归档时明确使用 `view: "history"`。历史查询可用时间筛选；关键词搜索需要指定 `ids`，或明确传 `allHistory: true`。未命中不会扩大范围。
3. 只在用户明确授权后通过 `wiki_milestone_write` 保存或关闭，传 `authorization: "user"`、读到的 `expectedVersion` 和稳定的 `requestId`；重试用同一 ID 和内容。保存后回读。

该功能与本机 Web 共用所选仓库的里程碑账本，不等同于旧任务纪要；不自动迁移现存任务，包含在 npm 1.6.0 的本机 stdio 工具列表中，不包含在远程 HTTP MCP 工具列表中。见[使用与验收](../docs/milestone-l1.md)。

## 任务交接

从 1.5.0 起，通过 `pwiki connect "/absolute/path/to/notes"` 取得配置。确认客户端工具列表中有 `wiki_checkpoint`。

1. `wiki_status` 确认项目。`wiki_context({source})` 有任务时只列候选摘要。用 `taskOffset` 接着读 `nextTaskOffset`。默认优先列进行中任务，已完成、取消、撤销的任务需 `includeClosed: true`。
2. 按用户意图匹配，有歧义先问。选定后传 `{source, taskId}` 恢复一项进度。查原文另传 `query`，查决策另传 `projectOnly: true`。不混用任务和文档范围。
3. 用户要求保存时，向 `wiki_checkpoint` 提交完整纪要。下面示例使用默认项目。多项目时加上 `source`。关联文件时把同项目 `wiki_read_entry` 返回的 `reference` 放入 `references` 数组，最多 8 份。

```json
{
  "taskId": "markdown-import",
  "id": "run-1",
  "title": "复测 Markdown 导入",
  "author": "Agent A",
  "authorization": "user",
  "verified": "关键词测试通过，命中示例文档。",
  "unverified": "中文文件名尚未复测。",
  "pendingDecision": "是否启用混合搜索待确认。",
  "next": "导入含中文文件名的样本。"
}
```

同一任务每次追加使用新 `id`，并把当前 `checkpoint.id` 作为 `previousId`。原请求重试复用原 ID，返回 `saved: false`。版本冲突先重读。更正写入完整新内容。撤销只传标识、标题、作者、授权、`previousId` 和 `status: "retracted"`。旧记录保留，不会自动恢复。任务状态可选 `active`（默认）、`pending`、`paused`、`blocked`、`completed`、`cancelled` 或 `retracted`。

用 `wiki_context({source, taskId})` 回读。用 `wiki_minutes({source, taskId})` 倒序查看历史，按 `nextOffset` 翻页。当前记录只在第一页首条。标题和进度正文受 `budget` 限制，元数据另计。遇到 `truncated` 时加大预算再判断。

无引用的纪要标为 `origin: "session"`。无版本依据时返回 `unverified`。文件哈希未变只证明文件一致，不证明测试已通过。任一引用变化或缺失时隐藏该条进度，返回 `review` 或 `unavailable`。

服务端不会自行读取聊天。`authorization: "user"` 由宿主声明用户已授权，不能代替宿主的权限检查。自动记录另需明确启用 `PWIKI_AUTO_CHECKPOINT=1` 并传 `authorization: "policy"`。纪要不会自动成为长期决策。

### 文件版本与恢复

- 用 `wiki_list_files` 按 `source` 和可选 `pathPrefix` 列索引路径。将 `nextOffset` 作为下一页 `offset`。
- **调用变更**　修改、改标题或移动文件时，必须将 `wiki_read_entry` 返回的 `revision` 作为 `previousRevision`。遇到 `REVISION_CONFLICT`，重读原文并合并。并发保护覆盖共享同一 `WIKI_HOME` 的新版 stdio 写入进程。外部编辑器、旧客户端直写和多主机写入不在此范围内。
- 停写后备份仓库 Markdown、附件及仓库内的 `.pwiki/` 里程碑账本，以及 `WIKI_HOME` 下的 `config.json`、`.checkpoints/`（含授权来源及历史关系）和 `areas/`（含决策）。保留隐藏目录。宿主授权策略单独管理。恢复到空数据目录后，将原件放回原绝对路径，用 `wiki_refresh` 重建对应源索引，再核对引用。源 ID 依赖路径，更换路径需另行迁移。

## MCP 发现与操作说明

支持 MCP discovery 的客户端连接后可直接读取服务初始化说明；Pwiki 还公开以下只读内容：

| 类型 | 名称 | 用途 |
|------|------|------|
| Resource | `pwiki://guide/operations` | 安全配置、检索、维护、语义搜索、精排与编译流程 |
| Resource | `pwiki://guide/tool-reference` | 按用途分组的 MCP 工具清单 |
| Prompt | `pwiki-search-workflow` | 带 `query` 参数的检索工作流模板 |
| Prompt | `pwiki-maintenance-workflow` | 变更数据源、索引或条目前的维护流程模板 |

在 Pi MCP Bridge 中，依次调用 `mcp_discover(action="catalog", server="pwiki")`、`mcp_discover(action="resource", server="pwiki", uri="pwiki://guide/operations")` 或 `mcp_discover(action="prompt", server="pwiki", name="pwiki-search-workflow", arguments={ query: "..." })` 即可按需读取。说明内容是服务端参考资料，宿主的授权与确认策略仍然有效。

### 搜索与读取

| 工具 | 说明 |
|------|------|
| `wiki_context` | 项目概览、决策复核和带引用的任务上下文 |
| `wiki_checkpoint` | 按授权追加一份完整的任务纪要 |
| `wiki_minutes` | 分页回顾一项任务的历史 |
| `wiki_list_files` | 分页列出一个源内的 Markdown 路径 |
| `wiki_remember` | 明确请求时在仓库保存决策回执；仓库正文优先 |
| `wiki_search` | 搜索，默认 hybrid；可指定 `source` + `pathPrefix` |
| `wiki_read_entry` | 按相对路径读全文；建议传入搜索结果的 `sourceId` |
| `wiki_read_chunk` | 按搜索结果中的 chunk 索引读取片段 |
| `wiki_read_context` | 读取片段及其前后上下文 |
| `wiki_area_list` | 列出专属领域知识 Markdown 文件 |
| `wiki_area_read` | 读取专属领域知识文件 |

`wiki_status` 会列出稳定的 source ID。设置 `source` 后，Pwiki 只读取该
物理分片；设置 `pathPrefix` 后，在关键词评分和向量相似度计算前排除路径外
内容。限定检索没有结果时不会回退到全局数据。读取搜索结果时应把返回的
`sourceId` 继续传给 `wiki_read_entry`、`wiki_read_chunk` 或
`wiki_read_context`。

旧领域文件在服务端本地数据目录，保留只读查询供核对迁移；默认不发布旧领域写工具。新的正文和知识写到已加载的目标仓库。用相对链接引用经授权放入仓库的附件原件。

写入工具也只作用于已加载的数据源。`wiki_create_entry`、`wiki_modify_entry`
接受 source ID、唯一 source 名称或 source 路径；`wiki_rename_entry` 和
`wiki_move_entry` 在多个 source 含有同名相对路径时必须传入 source。写入路径
会统一为小写 `.md`，省略后缀时自动补全；`wiki_refresh` 可直接使用
`wiki_status` 返回的 source ID。用 `wiki_modify_entry` 更新后，必须用 `wiki_read_entry` 回读仓库原文并校验 `contentHash`（或返回的 `revision`）。

### 数据源

| 工具 | 说明 |
|------|------|
| `wiki_load` | 加载目录 |
| `wiki_unload` | 卸载 / 列出 |
| `wiki_refresh` | 更新有变动的文档，并按需补齐向量 |

### 条目管理

| 工具 | 说明 |
|------|------|
| `wiki_create_entry` | 创建 .md 条目 |
| `wiki_modify_entry` | 覆盖修改 |
| `wiki_rename_entry` | 重命名 |
| `wiki_move_entry` | 移动 |

### 语义

| 工具 | 说明 |
|------|------|
| `wiki_enable_semantic` | 开关语义搜索 |
| `wiki_generate_embeddings` | 生成向量 |
| `wiki_list_models` | 模型列表（JSON） |

### Cross-Encoder 精排（默认关闭）

| 工具 | 说明 |
|------|------|
| `wiki_configure_reranker` | 显式开关及配置模型、dtype、候选数、长度与 batch 大小 |

`wiki_configure_reranker` 只写入现有 `config.json`，不会立即下载或加载模型。开启后，
下一次 `wiki_search(mode="hybrid")` 才会对 Hybrid/RRF 的前 `inputTopK` 条候选做
Cross-Encoder 精排。搜索结果会显示 `reranker` 分数和 `original rank`。

### 编译（需 API Key）

| 工具 | 说明 |
|------|------|
| `wiki_compile_status` | 编译状态 |
| `wiki_compile` | 编译单个 |
| `wiki_compile_all` | 批量编译 |
| `wiki_get_compile_prompt` | 获取编译 prompt |
| `wiki_store_compiled` | 存入编译结果 |

### 状态

| 工具 | 说明 |
|------|------|
| `wiki_status` | 总览（建议 first call） |
| `wiki_llm_status` | LLM 配置 |

## 前置条件

先调用 `wiki_status`。关键词检索无需模型。启用语义后按文件检查向量覆盖率。

## 环境变量

| 变量 | 用途 |
|------|------|
| `WIKI_HOME` | 数据目录 |
| `LLM_API_KEY` | LLM API Key |
| `LLM_API_BASE` | 自定义 API 地址 |
| `LLM_MODEL` | 自定义模型 |

### M6 本地实验：经验视角

`wiki_context` 照常用于事实与交接。仅在本地宿主设置 `PWIKI_ENABLE_PERSPECTIVES=1` 后，才会公开只读的 `wiki_perspective`。它要求明确的来源 ID 和档案 ID，把经验与同一查询的项目证据分栏；不增权、不写回、不改变模型身份，也不代理到远程网关。见 [经验视角设计与样例](../docs/perspectives.md)。
