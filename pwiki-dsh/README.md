# @llangtop/pwiki-dsh

Pwiki 与 DeepSeek Harness 的 Host bridge。当前版本提供只读知识库 Service 与模型工具，供后续文件浏览器 UI 复用。

## 能力

- `ctx.pwiki`：`status`、`listSources`、`listFiles`、`search`、`readEntry`、`readChunk`、`readContext`
- 静态 DSH Remote：`ctx.remote.pwiki.status/sources/files/search/entry/chunk/context`；Client 文件浏览器通过该 Remote，不再依赖动态 `host.call`。
- 模型工具：`pwiki_status`、`pwiki_list_files`、`pwiki_search`、`pwiki_read`、`pwiki_read_chunk`、`pwiki_read_context`
- 文件引用始终使用 `sourceId + relPath`，不向 DSH consumer 暴露绝对路径或内部索引对象。
- 默认搜索模式为 `hybrid`；source/pathPrefix 是严格 scope，不会无结果回退全局。
- 只读版本不会隐式 load、refresh、下载模型或修改 Markdown。

## DSH 静态组合

`cordis.patch.yml` 是可选的 Web profile overlay。它把 Pwiki provider 放在 Host composition，而不是 agent preset；这样 `WikiEngine`、BM25 和 source 状态不会按 session 重复创建。安装到 DSH workspace 后，将该 patch 作为 sibling overlay 应用，并用 `dsh web` 启动真实 GUI。

## 使用

```ts
import { plugin } from "@llangtop/pwiki-dsh";

ctx.plugin(plugin({
  basePath: "/path/to/.pwiki",
  backgroundEmbeddings: true,
  maxResults: 20,
  maxContentChars: 40000,
}));
```

推荐交互时序：

```text
pwiki_status
  → source 不存在时由宿主配置/加载 source
  → load 后 keyword 可用
  → refresh 后 semantic/hybrid ready
  → pwiki_list_files / pwiki_search
  → pwiki_read / pwiki_read_chunk / pwiki_read_context
```

## 文件浏览器边界

本包的 Host facade 已提供分页所需的 `listFiles` DTO，但不让 Client 直接访问文件系统。静态 Web 使用 Typert Remote Gateway；旧的 `registerPwikiRpc()` 仅保留给动态插件兼容测试，不是静态 composition 的数据通道。

本包现在还提供 `PwikiBrowserController`，负责 source、目录、文件预览和搜索的状态切换，并在 scope 变化时忽略过期响应。正式 DSH Web 文件浏览器应在 Client 半部使用 additive Slot（推荐 `shell.overlay` 或 settings section）持有该 controller，通过这些 RPC 调用 DTO。写入、移动、重命名、删除、refresh job 和 approval 仍属于后续版本。
