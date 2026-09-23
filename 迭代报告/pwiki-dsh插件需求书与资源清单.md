# Pwiki DSH 插件需求书与资源清单

- 文档状态：Draft
- 目标版本：Pwiki DSH Plugin v0.1
- 适用范围：将 `@llangtop/pwiki-core` 作为 DSH/Cordis 的可选知识库能力接入
- 关联项目：Pwiki `core`、DSH Cordis runtime、DSH tools/jobs/session

## 1. 背景与目标

Pwiki 当前已经将知识库能力集中在 `core`，由 `cli` 和 `mcp` 作为不同入口调用。DSH 插件不改变这一分层，而是在同一层级增加一个宿主适配器：

```text
pwiki-cli  ─┐
pwiki-mcp  ─┼──> @llangtop/pwiki-core
pwiki-dsh  ─┘
                 │
                 └──> DSH/Cordis runtime
```

`pwiki-dsh` 的目标是：

1. 在 Cordis 中创建并管理一个 Pwiki 能力实例；
2. 将 Pwiki 搜索、读取和状态能力注册为 DSH Service；
3. 按 DSH 配置挂载本地知识源；
4. 将只读检索能力注册为模型工具；
5. 将后台 embedding、refresh、compile 等任务纳入可观察、可取消、可排空的生命周期；
6. 不把 Cordis、MCP、CLI 依赖反向引入 Pwiki core；
7. 保持现有 CLI/MCP 行为和默认搜索模式兼容。

## 2. 非目标

v0.1 不做以下事情：

- 不重写 Pwiki 索引、BM25、向量或 chunk 算法；
- 不为 DSH 另建一套索引；
- 不要求立即将现有仓库拆成多个 npm 包；
- 不把 LLM compile 变成搜索强依赖；
- 不默认允许模型修改本地 Markdown、加载目录或卸载 source；
- 不把 SQLite、vector store、embedding pipeline、绝对文件路径暴露给 DSH consumer；
- 不自动在每次搜索时执行 `load` 或 `refresh`；
- 不把搜索结果静默注入 system prompt；
- 不替换现有 `pwiki-cli` 和 `pwiki-mcp`。

## 3. 当前 core 能力基线

插件必须以当前 `@llangtop/pwiki-core` 已有能力为基础，不复制实现。

### 3.1 数据源与索引

- 多 source 管理：添加、移除、列出 source；
- source ID、source name、source path；
- 每个 source 独立的 index、BM25 SQLite、vectors、manifest；
- Markdown 目录扫描；
- frontmatter、标题、tags、相对路径解析；
- source-relative `pathPrefix` 过滤；
- source scope 无结果时不回退到全局数据；
- 外部文件变化后的 refresh/reconcile；
- 删除、创建、修改、重命名、移动后的索引维护。

### 3.2 搜索

支持三种模式：

- `keyword`：BM25/字段加权关键词搜索；
- `semantic`：本地 ONNX embedding 语义搜索；
- `hybrid`：keyword + semantic 的 RRF 融合，默认模式；
- 可选 Cross-Encoder reranker，默认关闭，失败时保留原始 Hybrid 结果。

结果包含：

- `sourceId`；
- `relPath`、title、tags、snippet；
- score、semanticScore；
- chunkIndex、chunkHeading、headingPath；
- startLine、endLine；
- keyword evidence；
- 可选 rerankerScore、originalRank。

### 3.3 Chunk 与内容读取

- 全文读取；
- AST chunk 读取；
- chunk 前后文读取；
- headingPath、wikilinks、chunkTypeHint、行号等结构 metadata；
- 使用 `sourceId + relPath` 消除同名文件歧义。

### 3.4 语义模型与后台任务

- 内置 embedding model registry；
- 模型启用、选择、下载和 embedding 生成；
- background embedding queue；
- background queue 状态：running、queued、completed、failed、lastError；
- optional LLM compile：topic、concepts、aliases、normalizedText；
- optional Cross-Encoder reranker lazy load。

### 3.5 状态与诊断

`WikiStatus` 至少包含：

- 配置路径；
- source/file 数量；
-最近扫描时间；
- semantic 是否启用；
- embedding 数量；
- centroid 状态；
- 当前模型和维度；
- compiled 数量；
- background vector 状态；
- reranker 配置、加载状态和错误。

## 4. v0.1 用户场景

### 4.1 Agent 检索项目知识

1. DSH 启动并挂载 `pwiki-dsh`；
2. 插件加载配置中的 source；
3. Agent 调用 `pwiki_search` 或 `knowledge_search`；
4. 插件返回带 source、相对路径和 chunk 定位信息的结构化结果；
5. Agent 使用 `pwiki_read` 或 `pwiki_read_chunk` 获取证据；
6. 结果作为工具调用结果进入 DSH session log。

### 4.2 检查知识库状态

Agent 或宿主调用 status，确认：

- 是否有 source；
- keyword 是否可用；
- semantic 是否开启；
- embedding 是否落后；
- 是否存在后台任务失败；
- 是否需要显式 refresh。

### 4.3 常驻 DSH 进程关闭

插件卸载或 DSH 关闭时：

1. 停止接受新任务；
2. 取消尚未开始的后台任务；
3. 等待已开始的 scan/embed/compile 任务结束或明确取消；
4. 关闭 BM25 SQLite；
5. 释放 embedding/reranker 资源；
6. 移除 Service 和工具注册。

## 5. DSH 服务需求

### 5.1 服务名称

建议 v0.1 使用明确的 `ctx.pwiki`，避免在尚未支持多 provider 时过早引入知识库 registry。

未来当接口稳定并需要替换 provider 时，可迁移为 `ctx.knowledge`，或由 `ctx.pwiki` 实现 `KnowledgeService`。

### 5.2 服务边界

服务只暴露稳定的命令/查询 API，不暴露 `WikiEngine` 实例及内部存储对象。

```ts
interface PwikiDshService {
  status(signal?: AbortSignal): Promise<PwikiStatus>;

  listSources(signal?: AbortSignal): Promise<PwikiSource[]>;

  search(request: PwikiSearchRequest): Promise<PwikiSearchResult>;

  readEntry(request: PwikiReadEntryRequest): Promise<PwikiEntry | null>;

  readChunk(request: PwikiReadChunkRequest): Promise<PwikiChunk | null>;

  readContext(request: PwikiReadContextRequest): Promise<PwikiChunkContext | null>;

  // v0.2 以后开放
  refresh?(request: PwikiRefreshRequest): Promise<PwikiJobHandle>;
  load?(request: PwikiLoadRequest): Promise<PwikiJobHandle>;
  getJob?(jobId: string, signal?: AbortSignal): Promise<PwikiJobStatus>;
  cancelJob?(jobId: string): Promise<void>;
}
```

### 5.3 搜索请求

```ts
interface PwikiSearchRequest {
  query: string;
  mode?: "keyword" | "semantic" | "hybrid";
  source?: string;
  pathPrefix?: string;
  page?: number;
  limit?: number;
  includeContent?: boolean;
  signal?: AbortSignal;
}
```

约束：

- 默认 `mode` 必须为 `hybrid`，与 CLI/MCP 一致；
- `pathPrefix` 没有 `source` 时拒绝；
- source 不存在或不明确时返回结构化错误；
- search 不隐式 load、refresh、download model 或 compile；
- `includeContent` 必须有明确上限；
- 结果必须保留 `sourceId` 和 source-relative `relPath`。

### 5.4 读取请求

```ts
interface PwikiReadEntryRequest {
  source?: string;
  relPath: string;
  signal?: AbortSignal;
}

interface PwikiReadChunkRequest extends PwikiReadEntryRequest {
  chunkIndex: number;
}

interface PwikiReadContextRequest extends PwikiReadChunkRequest {
  before?: number;
  after?: number;
}
```

如果 `source` 省略，只有在相对路径全局唯一时才允许解析；否则返回 `AMBIGUOUS_SOURCE`。

### 5.5 错误模型

工具、CLI、MCP、DSH 不应依赖错误文本解析。建议统一错误码：

```ts
type PwikiErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_SCOPE"
  | "SOURCE_NOT_FOUND"
  | "SOURCE_AMBIGUOUS"
  | "ENTRY_NOT_FOUND"
  | "CHUNK_NOT_FOUND"
  | "INDEX_NOT_READY"
  | "SEMANTIC_DISABLED"
  | "EMBEDDING_UNAVAILABLE"
  | "JOB_NOT_FOUND"
  | "JOB_CANCELLED"
  | "CONFLICT"
  | "SERVICE_STOPPING"
  | "INTERNAL";
```

## 6. 模型工具需求

v0.1 默认只注册只读工具。工具注册依赖 `ctx.pwiki` 可用，不应在 provider 缺失时导致整个 DSH 启动失败。

### 6.1 `pwiki_search`

用途：在已挂载的 Pwiki source 中搜索相关文档或 chunk。

输入：

- `query`：非空搜索文本；
- `mode`：`keyword`、`semantic`、`hybrid`，默认 `hybrid`；
- `source`：可选 source ID/name/path；
- `pathPrefix`：可选 source-relative 路径；
- `page`、`limit`：有界分页；
- `includeContent`：可选，默认 false。

输出：结构化 JSON，至少包含 query、mode、total、results、scope 和 readiness 信息。

工具描述必须告诉模型：

- 首次使用先调用 status；
- source/pathPrefix 是严格范围，不会回退全局；
- 搜索命中后使用 `pwiki_read` 或 `pwiki_read_chunk` 获取正文；
- 结果中的 `sourceId` 应继续传给读取工具。

### 6.2 `pwiki_read`

用途：读取搜索命中的完整 Markdown 条目。

输入：`source`、`relPath`。

输出：title、sourceId、relPath、frontmatter/tags、content；必须有最大输出限制或使用 DSH 的 tool-result spill 策略。

### 6.3 `pwiki_read_chunk`

用途：读取命中的指定 chunk，减少向模型传输无关全文。

输入：`source`、`relPath`、`chunkIndex`。

输出：heading、headingPath、startLine、endLine、content 和 source reference。

### 6.4 `pwiki_read_context`

用途：读取命中 chunk 及其相邻 chunk。

输入：`source`、`relPath`、`chunkIndex`、`before`、`after`。

输出：中心 chunk、前后 chunk、边界信息和 source reference。

### 6.5 后续维护工具

以下工具默认不进入 v0.1：

- `pwiki_refresh`；
- `pwiki_load` / `pwiki_unload`；
- `pwiki_create` / `pwiki_modify` / `pwiki_move` / `pwiki_rename`；
- `pwiki_compile`；
- `pwiki_configure_reranker`。

它们需要 DSH approval、jobs、取消、权限和失败恢复设计后再开放。

## 7. 配置需求

建议配置由 Cordis Config schema 校验，`core` 只接收已经解析的显式配置。

```yaml
- id: pwiki
  name: "@llangtop/pwiki-dsh"
  config:
    enabled: true
    home: "~/.pwiki"
    modelId: "bge-base-zh-v1.5"
    semantic: true
    backgroundEmbeddings: true
    sources:
      - id: "workspace-docs"
        path: "./docs"
        readOnly: true
        enabled: true
    search:
      defaultMode: "hybrid"
      maxResults: 20
      maxContentChars: 40000
    reranker:
      enabled: false
    compiler:
      enabled: false
```

配置规则：

- `home` 必须是绝对化后的 Pwiki 数据目录；
- source path 必须在宿主允许的文件范围内；
- source ID 在一个 provider 实例内唯一；
- `defaultMode` v0.1 只能为 `hybrid`，避免入口行为漂移；
- semantic 关闭时不得因没有 embedding 阻塞 keyword search；
- compiler 默认关闭，缺少 LLM 时不能影响基础搜索；
- reranker 默认关闭，配置只影响后续搜索，不在启动时强制加载模型；
- 所有输出上限必须在配置 schema 中有界。

## 8. 生命周期需求

### 8.1 Mount

1. 校验 Cordis Config；
2. 解析 home、model、source 和输出限制；
3. 创建唯一 `WikiEngine`/provider 实例；
4. 注册 `ctx.pwiki`；
5. 按配置加载 source metadata；
6. 建立可用性状态；
7. provider ready 后注册模型工具。

启动阶段不得无条件执行全量 refresh、embedding、LLM compile 或 reranker 下载。若配置明确要求启动 refresh，应通过 job 并暴露状态，而不是阻塞整个 Cordis 启动。

### 8.2 Running

- 查询操作可并发，但必须保证 source scope 正确；
- refresh、CRUD、embedding 和 compile 任务必须有串行化/冲突控制；
- 每个异步操作接受 `AbortSignal`；
- 查询失败返回结构化错误，不吞掉 cause；
- 工具不得直接访问文件系统和内部 store。

### 8.3 Dispose

- 先拒绝新操作；
- 标记 service 为 stopping；
- 取消 queued jobs；
- 等待 active jobs quiesce；
- 调用 `waitForBackgroundTasks()` 或等价 drain；
- 关闭 BM25 SQLite；
- 释放模型和 reranker；
- 撤销 tool/service registration。

## 9. 安全与策略需求

- 所有 source path 必须规范化，禁止通过 `..` 越界；
- 对外返回 source ID 和相对路径，不默认返回绝对本地路径；
- 读取工具必须限制单次输出大小；
- 写操作必须经过 DSH 宿主确认/授权，不由 Pwiki plugin 自行绕过；
- semantic model 下载、LLM compile、reranker model load 应明确标记为可能产生资源/网络影响的操作；
- 不将 API key 写入 status、tool result 或 session log；
- 不让模型参数直接控制任意本地目录；
- tool error 不暴露 SQLite、内部栈或绝对 secrets path。

## 10. 兼容性需求

必须保持：

- `@llangtop/pwiki-core` 可独立被 CLI/MCP 使用；
- CLI 默认搜索模式为 `hybrid`；
- MCP 默认搜索模式为 `hybrid`；
- `load` 后 keyword 可用；
- `refresh` 后 semantic/hybrid 才视为 ready；
- source + pathPrefix 的严格过滤语义；
- 现有 `SearchHit` 核心定位字段；
- LLM compile 可选；
- reranker 默认关闭；
- DSH 未挂载 Pwiki 时，其他 DSH 能力仍可启动。

## 11. 验收标准

### 功能验收

- [ ] DSH 配置能成功挂载 Pwiki plugin；
- [ ] `ctx.pwiki` 在 provider ready 后可用；
- [ ] 未挂载 plugin 时不会污染或阻塞 DSH；
- [ ] hybrid/keyword/semantic 搜索结果与 core 基线一致；
- [ ] source/pathPrefix 限制有效且不会全局回退；
- [ ] 搜索结果可通过 sourceId + relPath 读取；
- [ ] chunk/context 能返回 heading 和 line range；
- [ ] 输出超过上限时安全截断或 spill；
- [ ] status 能反映 semantic、embedding、compile、queue、reranker 状态。

### 生命周期验收

- [ ] 一个 plugin instance 只创建一个 engine/provider；
- [ ] unload 后 tool 不再接受新请求；
- [ ] unload 不会遗留后台写入；
- [ ] SQLite 和模型资源正确释放；
- [ ] stop/restart 后 source/index 可恢复；
- [ ] 正在运行的任务不会绕过 dispose 继续写入已关闭的 store。

### 兼容性验收

- [ ] Pwiki 原有 core 测试全部通过；
- [ ] CLI 回归测试通过；
- [ ] MCP 工具 schema 和默认模式回归测试通过；
- [ ] DSH plugin 不修改 CLI/MCP 的行为；
- [ ] 没有向 core 引入 Cordis、MCP 或 DSH 依赖。

## 12. 实施阶段

### P0：只读接入

- 新增 `pwiki-dsh` 包/目录；
- 完成 Config、plugin、service；
- 注册 status、search、read、chunk、context；
- 复用现有 `WikiEngine`；
- 完成 mount/dispose 和只读工具测试。

### P1：后台任务与维护状态

- 将 refresh、embedding、compile 包装为 job；
- 暴露 job status、cancel、failure；
- 接入 DSH jobs 或等价任务服务；
- 增加并发、停止、重启、失败恢复测试。

### P2：受控写能力

- load/unload；
- create/modify/rename/move；
- approval 和 source write policy；
- CRUD 后 BM25/vector/manifest 一致性验证。

### P3：高级能力

- LLM compile provider；
- Cross-Encoder reranker；
- Web/TUI 知识结果展示；
- 在确认公共接口稳定后再提炼 application/facade 或物理拆包。

# 资源清单

## A. 新增代码资源

### A.1 `pwiki-dsh` 包

建议初始目录：

```text
pwiki-dsh/
├── package.json
├── tsconfig.json
├── README.md
└── src/
    ├── config.ts              # DSH Config schema 与默认值
    ├── types.ts               # DSH 层请求/响应 DTO
    ├── errors.ts              # 错误码和错误映射
    ├── service.ts             # PwikiDshService
    ├── provider.ts            # WikiEngine 实例组装和生命周期
    ├── plugin.ts              # Cordis plugin/service 注册
    ├── tools.ts               # 只读模型工具注册
    ├── jobs.ts                # P1：refresh/embed/compile 任务桥接
    └── index.ts               # public exports
```

### A.2 core 侧最小改动

v0.1 只允许必要的兼容性改动：

- 增加供 DSH 使用的显式 `EngineConfig` 入口；
- 增加统一的 shutdown/drain 调用；
- 确认 `backgroundEmbeddings` 状态可读取；
- 确认 `readEntry/readChunk/readContext` 的 source scope 行为；
- 不将 Cordis 类型加入 core；
- 不把 DSH 配置写入 core 的环境变量读取逻辑。

若现有 API 不足，优先新增兼容方法，不修改 CLI/MCP 已使用的方法签名。

## B. DSH 侧依赖资源

### B.1 必需依赖

- DSH Cordis runtime / `Service` / `Context` 类型；
- DSH tool registry；
- DSH Config schema 机制；
- DSH plugin loader/config mount 机制；
- DSH tool-result output/spill 机制；
- Node.js 22 runtime，与 Pwiki core 当前要求一致。

### B.2 P1 依赖

- DSH jobs service：后台任务、状态、取消、结果收集；
- DSH lifecycle/effect：plugin unload 自动清理；
- DSH logger/telemetry：任务耗时、embedding 失败、索引状态；
- DSH approval/interaction：写操作和模型下载确认。

### B.3 可选依赖

- DSH LLM service：LLM compile；
- DSH session service：工具结果自动进入持久 session log；
- DSH Web/TUI attachment 或 spill：大段 Markdown 结果外置；
- DSH workspace/fs service：后续替换 source reader，当前不作为 v0.1 强依赖。

## C. 运行时资源

- Pwiki home：默认 `~/.pwiki` 或 DSH 配置指定目录；
- source 目录及其 Markdown 文件；
- 每个 source 的 `index.json`；
- `bm25.sqlite3`；
- `vectors.json`；
- `manifest.json`；
- compiled metadata 目录；
- 本地 ONNX embedding model 缓存；
- 可选 Cross-Encoder model 缓存；
- 可选 LLM API 配置，但不得写入 Pwiki status 或模型上下文。

## D. 测试资源

### D.1 单元测试

- Config schema 默认值和非法配置；
- source/pathPrefix scope 校验；
- DTO 映射和错误映射；
- 工具参数 schema；
- provider ready/stopping 状态；
- 未挂载 provider 时的 graceful behavior。

### D.2 集成测试

- 真实 `WikiEngine` + 临时 source 目录；
- keyword、semantic、hybrid 搜索；
- source shard 隔离；
- entry/chunk/context read；
- embedding disabled/missing/ready 三种状态；
- reranker disabled/failure fallback；
- background queue 状态。

### D.3 生命周期测试

- mount → status → search；
- unload 时拒绝新请求；
- active embedding 任务完成后关闭；
- queued task cancellation；
- SQLite close 后无后台写入；
- stop/restart 后索引可读；
- 两个 DSH plugin instance 不共享错误的 source/config 状态。

### D.4 DSH 真实组合测试

- Cordis Loader 能解析 plugin；
- 配置 schema 能通过；
- `ctx.pwiki` 服务可注入；
- tool schema 出现在正确的 agent scope；
- plugin 卸载后 service/tool 消失；
- DSH 未配置 Pwiki 时其他基础 profile 仍可启动。

## E. 文档资源

- `pwiki-dsh/README.md`：安装、配置、工具和已知限制；
- DSH 配置示例：`cordis.yml` 或对应 profile patch；
- 工具描述：必须包含前置条件和下一步；
- 资源生命周期说明：load → refresh → search/read；
- source scope 与路径安全说明；
- 编译、embedding、reranker 的可选性说明；
- 兼容矩阵：core/CLI/MCP/DSH 版本关系；
- 本需求书对应的验收记录。

## F. 发布与运维资源

- workspace project reference 或等价构建配置；
- DSH plugin package manifest 和 runtime dependency 声明；
- DSH Loader 配置解析/依赖闭包登记；
- Node 22 CI 环境；
- 临时 source fixture；
- embedding model 下载缓存策略；
- queue/job 日志和失败诊断；
- shutdown drain 超时和异常策略；
- 版本兼容与 deprecated shim 计划。

## G. 风险与待决策项

| 项目 | 当前建议 | 决策时点 |
|---|---|---|
| Service key | v0.1 使用 `ctx.pwiki` | 多 provider 前确认是否迁移 `ctx.knowledge` |
| 是否引入 application 包 | 暂不物理拆分，先以薄 facade 验证 | CLI/MCP/DSH 出现重复业务逻辑时 |
| DSH 是否默认挂载 source | 默认不自动加载未知目录 | profile 配置阶段 |
| 启动是否自动 refresh | 默认不自动 refresh | 需要明确启动延迟和权限后 |
| 写工具是否开放 | v0.1 关闭 | approval/jobs 完整后 |
| LLM compile | 可选、异步 | `ctx.llm` 接入后 |
| reranker | 默认关闭、lazy load | 性能和模型资源验证后 |
| `ctx.fs` 替换本地 scanner | v0.1 不做 | 需要远程/受限 workspace 时 |
| 物理拆 npm 包 | 延后 | 公共接口和兼容矩阵稳定后 |

## 13. 完成定义

当以下条件全部满足时，`pwiki-dsh` v0.1 可交付：

1. `pwiki-dsh` 能在 DSH Cordis 配置中挂载；
2. `ctx.pwiki` 提供 status、search、read、chunk、context；
3. 只读工具可以被正确注册并返回结构化结果；
4. source scope、路径安全和输出上限有测试；
5. mount/dispose、队列 drain、SQLite/model 释放有测试；
6. core、CLI、MCP 现有测试和行为不回归；
7. 文档明确 load → refresh → search 的时序；
8. 未配置 Pwiki 时 DSH 仍可正常启动；
9. 未解决的 P1/P2 工作已经列入后续计划，而不是隐含在 v0.1 中。
