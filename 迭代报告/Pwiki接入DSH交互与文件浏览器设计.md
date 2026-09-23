# Pwiki 接入 DSH：交互逻辑与文件浏览器设计

- 文档状态：Proposal
- 目标版本：Pwiki DSH Plugin v0.1（只读可交付）/ v0.2（受控维护）
- 依据：`pwiki-dsh插件需求书与资源清单.md`、当前 Pwiki core API、DSH 当前 workspace/fs/UI 能力

## 1. 设计结论

Pwiki 接入 DSH 不应把现有知识库目录简单映射成一个“打开文件”按钮，也不应替换 DSH 原有的 Workspace Browser。推荐增加一个独立的 **Pwiki Knowledge Browser**：

```text
DSH Sidebar footer
        │
        └── Knowledge（入口）
              │
              ├── Sources（数据源切换/状态）
              ├── File Browser（目录树/文件列表）
              ├── Preview（Markdown 阅读与 chunk 定位）
              └── Search（严格 source/path scope 的检索）
```

核心原则：

1. **Workspace 与 Knowledge 分离**：Workspace 管理 DSH 会话工作目录；Knowledge 管理 Pwiki 已挂载的知识源。
2. **读写分阶段**：v0.1 只读浏览、搜索、预览；v0.2 才开放受 approval 保护的文件写入。
3. **source 是第一层作用域**：所有文件、搜索、读取、维护操作都携带 `sourceId`；不得只用相对路径跨 source 猜测。
4. **文件浏览器是证据入口，不是索引替代品**：浏览器读取由 Pwiki Service 负责，不能由 Client 直接读本地文件，也不能把 SQLite/vector store 暴露给 UI。
5. **搜索与浏览互相联动**：搜索结果可定位到 source、文件、chunk、行号；文件浏览器可反向限定搜索范围。
6. **生命周期显式可见**：用户能看到 load/refresh/embedding 是否完成，但打开浏览器不会隐式触发 refresh、下载模型或 compile。

## 2. DSH 中的页面与入口

### 2.1 入口位置

使用 DSH 的 `sidebar.footer.action` 增加 `Knowledge` 入口，不替换 `sidebar.workspaces`。点击后打开一个独立的知识库面板，优先使用 `shell.overlay` 或完整的 `settings.section` 页面，避免把整个 Sidebar 变成 Pwiki 专属 UI。

推荐交互：

- 桌面宽屏：右侧 details 区域承载预览，左侧保留 DSH 会话列表；
- 窄屏/无 details：使用 frame-wide overlay 展示 Knowledge Browser；
- 配置入口：`settings.section` 增加 `Pwiki` 页面，负责 source、home、语义模型和权限策略，不承担日常文件浏览。

### 2.2 面板布局

```text
┌──────────────────────────────────────────────────────────────┐
│ Knowledge  [source selector] [Refresh status] [Close]        │
├───────────────┬───────────────────────────────┬──────────────┤
│ Source rail   │ File browser                  │ Preview      │
│               │                               │              │
│ ● docs        │ breadcrumbs                   │ title        │
│   126 files   │ filter / sort                 │ tags         │
│ ● notes       │ tree/list                     │ markdown     │
│   42 files    │                               │ chunk refs   │
│               │                               │              │
│ + Add source  │                               │ Open in chat │
└───────────────┴───────────────────────────────┴──────────────┘
```

v0.1 可先实现两栏：`source + file list`、`preview`；搜索结果通过顶部切换进入列表，避免第一版同时维护复杂三栏响应式布局。

## 3. 文件浏览器完整能力定义

### 3.1 数据模型

Client 只接收 DTO，不接收 `WikiEngine`、Service、SQLite 或绝对路径：

```ts
type PwikiSourceView = {
  id: string
  name: string
  fileCount: number
  pathLabel?: string       // 可选的安全展示名，不返回绝对路径
  semantic: 'ready' | 'disabled' | 'not-ready' | 'error'
  lastRefresh?: string
}

type PwikiFileNode = {
  sourceId: string
  relPath: string
  name: string
  kind: 'directory' | 'file'
  title?: string
  tags?: string[]
  childCount?: number
  modifiedAt?: string
  size?: number
}

type PwikiFilePage = {
  sourceId: string
  pathPrefix: string
  items: PwikiFileNode[]
  nextCursor?: string
  truncated: boolean
}

type PwikiEntryView = {
  sourceId: string
  relPath: string
  title: string
  tags: string[]
  frontmatter: Record<string, string | string[] | number | boolean>
  content: string
  truncated: boolean
  maxChars: number
}

type PwikiChunkView = {
  sourceId: string
  relPath: string
  chunkIndex: number
  heading?: string
  headingPath?: string[]
  startLine: number
  endLine: number
  content: string
}
```

约束：

- `sourceId + relPath` 是唯一文件引用；
- `pathPrefix` 必须伴随 `sourceId`；
- Client 不自行拼接绝对路径；
- hidden 文件、非 Markdown 文件是否展示由 Host/Service 的明确策略决定；默认只展示 Pwiki 可索引的 Markdown 条目和目录；
- 文件内容、搜索结果、目录列表均有服务端上限；超限返回 `truncated`，不静默丢失。

### 3.2 浏览流程

1. 打开 Knowledge 面板；
2. 请求 `status` 和 `listSources`；
3. 若没有 source，展示空状态：`Add source`、配置说明和 `load → refresh → search` 时序；
4. 选择 source 后请求根目录 `listFiles({ source, pathPrefix: '' })`；
5. 点击目录只更新 `pathPrefix`，不改变 source；
6. 点击文件请求 `readEntry({ source, relPath })`；
7. Preview 中渲染标题、tags、Markdown、目录/heading 导航；
8. 点击搜索命中时，直接打开文件并滚动到 `startLine/endLine` 或对应 chunk；
9. 切换 source 或退出面板时取消未完成请求，防止旧 source 的响应覆盖新状态。

### 3.3 列表交互

必须提供：

- 面包屑：source 名称 → `pathPrefix` 各级目录；
- 目录/文件分组或统一列表；
- 名称、更新时间、类型的排序；
- 当前目录过滤；
- 空目录、读取失败、结果截断、source 不可用四种明确状态；
- 可恢复的“重试”操作；
- 最近打开文件（仅内存态，第一版不需要新增持久化）；
- 文件定位标识：`sourceId / relPath / chunkIndex / line range`。

推荐默认排序：目录优先，文件按标题/名称升序；搜索模式下按搜索分数排序，不与文件浏览排序混用。

### 3.4 Preview 交互

Preview 必须是只读证据视图：

- 显示 source、相对路径、标题、tags；
- Markdown 内容安全渲染；
- heading 目录可点击；
- 搜索进入时高亮命中片段；
- chunk 视图显示 `chunkIndex`、heading、行号范围；
- “引用到当前对话”只生成结构化引用，不把完整正文静默塞进 prompt；
- “在工具结果中查看”优先使用 DSH spill，而不是渲染无限长文本；
- 找不到文件时保留错误原因和返回搜索入口。

## 4. 搜索与文件浏览的统一交互

### 4.1 搜索栏

搜索栏固定显示当前 scope：

```text
[docs / docs/api]  [hybrid ▼]  搜索知识库...
```

规则：

- 默认 `hybrid`，与 CLI/MCP 一致；
- `keyword`、`semantic`、`hybrid` 切换必须显示 semantic readiness；
- source 和 pathPrefix 是严格范围，不会无结果时回退全局；
- 首次使用先读取 status；UI 不因为用户点击搜索而隐式 load/refresh；
- 搜索结果最少显示标题、source、relPath、snippet、score、chunk/行号；
- 点击结果打开 Preview；
- 读取全文/相邻 chunk 是显式动作。

### 4.2 状态提示

状态组件按优先级显示：

1. `service unavailable`：插件未挂载或初始化失败；
2. `no source`：需要 Add source；
3. `keyword ready / semantic not ready`：关键词可用，语义/混合尚未 ready；
4. `refresh required`：source 已加载但索引/embedding 落后；
5. `background task failed`：给出重试/查看详情；
6. `ready`：可搜索、可浏览。

状态提示不能暴露绝对 home、SQLite 路径、模型缓存路径或 secret。

## 5. Service 与 Tool 边界

### 5.1 v0.1 只读 Service

建议保留需求书中的 `ctx.pwiki`，增加文件浏览所需的只读方法：

```ts
interface PwikiDshService {
  status(signal?: AbortSignal): Promise<PwikiStatus>
  listSources(signal?: AbortSignal): Promise<PwikiSource[]>
  listFiles(request: {
    source: string
    pathPrefix?: string
    cursor?: string
    limit?: number
  }, signal?: AbortSignal): Promise<PwikiFilePage>
  search(request: PwikiSearchRequest): Promise<PwikiSearchResult>
  readEntry(request: PwikiReadEntryRequest): Promise<PwikiEntry | null>
  readChunk(request: PwikiReadChunkRequest): Promise<PwikiChunk | null>
  readContext(request: PwikiReadContextRequest): Promise<PwikiChunkContext | null>
}
```

`listFiles` 应由 provider 通过 source 的索引/安全 reader 实现。它不能让 Client 传任意本地目录，也不能返回 source 外的文件。

### 5.2 DSH Tools

v0.1 注册：

- `pwiki_status`
- `pwiki_search`
- `pwiki_list_files`
- `pwiki_read`
- `pwiki_read_chunk`
- `pwiki_read_context`

每个工具描述必须包含：前置条件、严格 scope 语义、结果后的下一步。工具结果使用结构化 JSON，正文有界；大内容交给 DSH spill。

v0.2 才考虑：

- `pwiki_refresh`
- `pwiki_load` / `pwiki_unload`
- `pwiki_create` / `pwiki_modify` / `pwiki_move` / `pwiki_rename`

写工具必须经过 DSH approval、jobs、取消和冲突检测，不能因为 UI 有“编辑”按钮就直接暴露。

## 6. 文件管理状态机

```text
unmounted
   │ plugin mount
   ▼
starting ──error──> unavailable
   │
   ▼
ready-without-source ──load source──> source-loaded
   │                                      │
   │                                      └──refresh──> indexing
   │                                                        │
   │                                     ┌──────────────────┴───────────────┐
   │                                     ▼                                  ▼
   │                                  ready                              index-error
   │
   └──dispose──> stopping ──drain──> stopped
```

每次请求都检查 `stopping`。dispose 顺序：拒绝新请求 → 取消 queued jobs → drain active jobs → 关闭 engine/store → 撤销 service/tool/UI。

## 7. 受控写能力（v0.2）

文件管理完整能力不等于第一版立即开放写入。写入设计如下：

1. 用户点击编辑，UI 先读取 entry version/mtime；
2. 编辑器只持有 `sourceId + relPath + expectedVersion`；
3. 保存前由 Host 校验 source policy、路径安全和 expected version；
4. 冲突时返回 `CONFLICT`，要求用户重新加载/合并；
5. 写入通过 `WikiEngine` 的 CRUD API，禁止 UI 直接调用 fs；
6. BM25、manifest、vector 更新纳入 job 状态；
7. 保存完成后 Preview 标记 `keyword updated / semantic pending`；
8. 删除、移动、重命名必须二次确认，并显示会影响的索引范围；
9. 所有写操作可取消、可观察，插件卸载时不得遗留后台写入。

## 8. DSH 实现映射

### Host

- 使用 Pwiki core 的 `WikiEngine`，新增薄的 `pwiki-dsh` facade；
- 复用 DSH `fs` 做受策略约束的读取/目录能力，或由 Pwiki source reader 做范围校验后读取；
- 使用 `harness.handle` 提供 Client 专用 JSON RPC；
- 使用 DSH `tools` 注册模型工具；
- 使用 `jobs` 包装 refresh/embed/compile（P1）；
- 使用 `spillStore` 处理大正文结果；
- 只通过 `ctx.effect()` 管理所有 service/tool/job/listener disposer。

### Client

- 使用 `sidebar.footer.action` 增加入口；
- 使用 `settings.section` 增加配置页；
- 使用 `shell.overlay` 或 additive details 内容承载浏览器；
- 不替换 `sidebar.workspaces`，不干扰 Workspace Browser；
- 通过 host RPC 获取 DTO；
- 所有请求绑定 AbortController，切换 source/path 时取消旧请求；
- 使用现有 theme tokens/CSS 变量，避免操作 DSH 全局 DOM。

### 不推荐

- 不在 Client 使用 `fetch`、`window`、`document` 读取文件；
- 不在 Pwiki 插件内部复制一套 DSH Workspace Browser；
- 不把 Pwiki source 自动注册成 DSH workspace；
- 不把绝对路径、store 文件或模型路径作为公开 DTO；
- 不使用动态插件直接改仓库配置来“伪装”成长期功能；正式能力应落入 `pwiki-dsh` 包和 Cordis composition。

## 9. 实施切片与验收

### Slice A：只读 Host facade

- `pwiki-dsh` 包骨架、配置、DTO、错误码；
- `ctx.pwiki`：status/listSources/listFiles/search/read/chunk/context；
- source/pathPrefix 安全测试；
- 未挂载 Pwiki 时 DSH 其他能力正常启动。

### Slice B：工具接入

- 6 个只读工具；
- 工具 schema、描述、结果上限和 spill；
- 工具结果可携带 `sourceId + relPath + chunkIndex`。

### Slice C：文件浏览器 UI

- Knowledge 入口；
- source rail、breadcrumbs、文件列表、空态/错误态；
- Preview、chunk 行号定位、搜索联动；
- HMR/刷新后验证现有 DSH GUI，不启动替代服务器。

### Slice D：状态与后台任务

- status readiness；
- refresh/embedding jobs；
- stopping/drain/restart 测试；
- 失败恢复和取消。

### Slice E：受控编辑

- approval + write policy；
- create/modify/move/rename/delete；
- conflict 和索引一致性；
- 完整文件管理验收。

验收重点：

- source 隔离：同名文件不会串源；
- pathPrefix 严格过滤且不全局回退；
- 浏览、搜索、预览、chunk 定位形成闭环；
- 大文件不会无限渲染或无限进入 session log；
- load → refresh → search/read 的时序在 UI、工具描述和 README 中一致；
- plugin stop/dispose 后 service、tool、UI、后台任务均不残留。

## 10. 当前推荐决策

本轮先实现 **Slice A + Slice B + Slice C 的最小闭环**，即：

```text
挂载 source → status → 浏览文件 → 预览 Markdown
                         ↘ 搜索 → 命中定位 → 读取 chunk/context
```

暂不实现写入按钮和编辑器；但 DTO、Service、UI 状态和权限边界按 v0.2 预留，避免后续再次重做文件浏览器。
