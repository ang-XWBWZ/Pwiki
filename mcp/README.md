# @llangtop/pwiki-mcp

Pwiki 为支持 stdio MCP 的客户端提供 28 个工具。Agent 可以检索本地 Markdown、引用具体行、恢复项目决策并发现过期证据。需要 Node.js 22 或更高版本。

## 安装

```bash
npm install -g @llangtop/pwiki-cli@1.4.0 @llangtop/pwiki-mcp@1.4.0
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

- `WIKI_HOME` 存放本地索引和领域文件。默认使用 `~/.pwiki`。需要独立数据时使用不同的目录。
- `WIKI_SOURCE` 可选，必须是已选定的绝对目录。连接时比较 Markdown 正文哈希，首次构建关键词索引，重连时只更新变动的文档。不会在连接时生成向量。它为查询和刷新提供默认值，显式传入其他已注册的 source 仍然有效。
- 未设置默认目录时，服务不会扫描客户端工作目录。首次调用 `wiki_status` 查看下一步。若为空，调用 `wiki_load` 后立即可以用关键词查询。语义和混合检索还需要 `wiki_enable_semantic` 和 `wiki_refresh`。外部编辑后也要刷新。
- 有多个源且没有默认值时，先从 `wiki_status` 选择一个 ID 传给 `wiki_context`。普通 `wiki_search` 保留跨源查找能力。
- 支持结构化结果的客户端读取 `structuredContent`。文本客户端可以读取 `content`。工具失败时请检查 `isError` 和下一步提示。

### 离线变更与会话内编辑

`wiki_status` 的 `onConnect` 汇总本次连接时同步的变动。要在会话中只读检查指定目录，传入 `{"source":"<ID>","checkChanges":true}`。返回的 `changes` 包含新增、修改、移除和未变化的数量，并列出最多 20 个变动路径。`omitted` 表示省略的条数。移除或改名不会在其他项目中寻找同名文件。

调用 `wiki_refresh` 应用变动并补齐已启用的向量。更换词典或分词器后，传入 `{"source":"<ID>","full":true}` 重建关键词索引。没有默认目录也没有指定 source 时，刷新会作用于所有已加载目录。

## 返回项目

调用 `wiki_context` 并传入 `{"query":"如何校验写入结果"}`，从 `passages` 选出支持结论的原文。默认最多返回 5 段原文和 5 个决策，`budget` 限制原文与决策正文的合计 UTF-16 长度，默认 3000，不含元数据。检查 `truncated` 与 `refresh`。需要完整原文时按 source ID 和 path 读取。

仅在用户要求保存时调用 `wiki_remember`，传入短名称 `key`、包含原因的 `decision` 以及原样复制的 `passages[i].citation`。记录保存为当前数据目录下的 Markdown 领域文件。再次调用 `wiki_context`，省略 query，即可检查该项目的记录。有 query 时只显示命中文档关联的记录。

| 状态 | 含义 |
| --- | --- |
| `unchanged` | 整份引用文件的文本哈希未变。仍需判断原有结论是否适用。 |
| `review` | 引用发生变化。服务只返回定位信息，隐藏原结论。 |
| `unavailable` | 来源不可用或文件已移走。不会自动切换到同名文件。 |

刷新后重新检查证据，确认替换时再传入新 citation 和旧记录的 `revision` 作为 `previousRevision`。校验覆盖单份 Markdown 文本。其他文档更新或现实情况变化需要人来判断。领域文件是供核查的资料，不能授予操作权限。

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
| `wiki_remember` | 保存已确认的决策及其原文引用 |
| `wiki_search` | 搜索，默认 hybrid；可指定 `source` + `pathPrefix` |
| `wiki_read_entry` | 按相对路径读全文；建议传入搜索结果的 `sourceId` |
| `wiki_read_chunk` | 按搜索结果中的 chunk 索引读取片段 |
| `wiki_read_context` | 读取片段及其前后上下文 |
| `wiki_area_list` | 列出专属领域知识 Markdown 文件 |
| `wiki_area_read` | 读取专属领域知识文件 |
| `wiki_area_write` | 创建或完整替换专属领域知识文件 |

`wiki_status` 会列出稳定的 source ID。设置 `source` 后，Pwiki 只读取该
物理分片；设置 `pathPrefix` 后，在关键词评分和向量相似度计算前排除路径外
内容。限定检索没有结果时不会回退到全局数据。读取搜索结果时应把返回的
`sourceId` 继续传给 `wiki_read_entry`、`wiki_read_chunk` 或
`wiki_read_context`。

领域知识文件位于服务端 `<WIKI_HOME>/areas/<areaId>.md`，不属于 source，也不会触发
索引、向量或内部查询 Loop。`wiki_area_write` 是完整替换语义；写入后使用
`wiki_area_read` 回读并校验 `contentHash`。外部 Agent 可以把回读内容作为自己的
上下文资料，再按正常 Pwiki 工具流程进行检索。

写入工具也只作用于已加载的数据源。`wiki_create_entry`、`wiki_modify_entry`
接受 source ID、唯一 source 名称或 source 路径；`wiki_rename_entry` 和
`wiki_move_entry` 在多个 source 含有同名相对路径时必须传入 source。写入路径
会统一为小写 `.md`，省略后缀时自动补全；`wiki_refresh` 可直接使用
`wiki_status` 返回的 source ID。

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
