# Pwiki

**本地 Markdown 知识库，让人和 AI Agent 在下一次会话里接着工作。**

Pwiki 让你从项目文档里找出原文，带着文件、行号和内容哈希保存一项决策。换一个 Agent，或几个月后重启项目，都能重新查看依据。如果引用的文档发生变化，Pwiki 会把这项决策标记为待复核，暂时隐藏原结论。

[快速安装](#快速安装) · [接入 Agent](#接入-agent) · [标准 Skill](#标准知识使用-skill) · [命令行](cli/README.md) · [MCP 工具](mcp/README.md) · [引擎与架构](docs/engine.md) · [测试与性能](experiments/resume/README.md) · [迭代里程碑](docs/milestones.md)

> Pwiki is a local-first Markdown knowledge engine for people and AI agents. Search your own files, cite the relevant lines, and carry reviewed decisions across sessions.

## 本地任务交接

在一个会话中说“把 Markdown 导入的验证结果和下一步留给下个 Agent”。新会话说“继续复测导入”。若同时有 PDF 导入任务，Agent 会先请你选择。纪要按项目和任务追加，长期决策单独确认。

本功能从 1.5.0 开始提供。已安装依赖的仓库可执行 `npx tsc -b cli mcp`，再用 `node cli/dist/index.js connect "/absolute/path/to/notes"` 生成本地配置。详见 [MCP 任务交接与版本检查](mcp/README.md#任务交接)。

## Docker 工作栈（源码版）

用 [Docker 自托管与工作栈](ops/README.md) 部署 HTTPS MCP，以及独立的断网入库、OCR 复核和向量 worker。查看 [里程碑验证记录](docs/roadmap-verification.md) 区分已实测的能力和部署前仍需验证的场景。Docker 镜像从源码构建，不随 npm 包安装。

## 1.5.0 更新

- **跨会话任务交接**：按项目保存和回读已授权的纪要，检查引用版本。
- **自托管工作栈**：HTTPS MCP、隔离的离线入库与向量 worker；OCR 副稿待复核，不自动入库。
- **文档版本**：同一逻辑文档只索引最近成功发布的修订。旧库先看[迁移说明](ops/realistic/migration/README.md)。
- **Skill 与实验**：短入口按需读参考；经验视角仍默认关闭。真机跨网与生产私有库未验收。

## 1.4.0 更新

- **接入更简单**　`pwiki connect` 生成使用绝对路径的 MCP 配置。指定 `WIKI_SOURCE` 后，服务在连接时同步该目录的关键词索引。
- **跨会话恢复**　`wiki_context` 返回项目概览或带引用的检索结果。`wiki_remember` 将用户确认过的决策和依据保存到独立 Markdown 文件。
- **可核对的来源**　关键词预览优先展示匹配权重更高的原文。CLI 和 MCP 在展示结果前检查文件，隐藏已过期的预览。
- **增量刷新**　按正文哈希识别新增、修改和删除。可以先只读检查变动，再更新索引。向量覆盖率按文档统计。
- **升级提示**　从 1.3.x 升级后，已有知识源可运行一次 `pwiki refresh` 补齐正文哈希。使用 `WIKI_SOURCE` 的 MCP 服务会在连接时同步关键词索引。使用语义检索时仍需刷新向量。

## 快速安装

| 你想做什么 | 从这里开始 |
| --- | --- |
| 搜本机 Markdown | 安装 CLI，在项目目录加载并查原文 |
| 给本机 Agent 用 | 同时安装 MCP，验证一条真实引用，再重连客户端 |
| 跨设备自托管 | [先用 Docker 跑合成资料](deploy/README.md)，再配置自己的 HTTPS、OAuth 与项目 |

需要 Node.js 22 或更高版本。将 CLI 和 MCP 安装在同一个 Node.js 环境中。

```bash
npm install -g @llangtop/pwiki-cli@1.5.0 @llangtop/pwiki-mcp@1.5.0
pwiki --version
```

进入一个已经包含 Markdown 文档的项目目录，试着找出项目是如何构建的。

```bash
pwiki load .
pwiki search "构建" -k
pwiki context "项目如何构建" -k --source .
pwiki resume --source .
```

**加载后立即可用关键词检索。** 这一步不需要 API Key，也无需下载模型。若有多个项目，给 `context` 和 `resume` 指定 `--source`，可使用目录路径、唯一名称或 `pwiki status` 列出的 ID。

### 下一版上手流程（源码验证中）

[上手流程验收记录](docs/onboarding.md)

从这个分支的仓库根目录运行 `npm ci` 和 `npm run build` 后，进入你的 Markdown 项目目录，运行：

```bash
node "/path/to/Pwiki/cli/dist/index.js" start . --query "笔记中已有的词"
node "/path/to/Pwiki/cli/dist/index.js" connect . --query "笔记中已有的词"
```

第一条只建关键词索引，显示原文、文件名和行号。第二条用生成的配置启动一个真实本地 MCP 会话，核对搜索结果里的引用；它不代表你的 Agent 客户端已读到配置。把生成的配置加到客户端后重连，对 Agent 说：「用 Pwiki 查这个词，给我原文、文件和行号。」看到自己的原文才算接通。

命令默认不写客户端设置。支持 `mcpServers` 的严格 JSON 文件可显式加 `--write /path/to/client.json`，先用不带 `--write` 的命令预览。写入保留其他设置、备份原文件，并拒绝覆盖不同的现有 Pwiki 条目。关闭客户端再改配置，用完重连；TOML 或带注释的 JSON 请按客户端方式手动配置。项目路径只是本地会话的默认搜索来源，不是权限隔离。

下一版 npm 安装默认不拉语义推理运行库。只有要用语义检索或精排时，才在同一个 Node 环境运行 `npm install -g "@huggingface/transformers@^3"`。已有模型和向量无需仅因这个变化重建。源码和 Docker 构建仍带推理依赖。这些变化尚不在已发布的 npm 1.5.0 包中。

### 启用语义和混合检索

```bash
pwiki setup
pwiki refresh .
pwiki search "怎样从上次的工作继续" -s --source .
pwiki search "怎样从上次的工作继续" --source .
```

`setup` 准备并启用本地模型。每次 `load` 新目录后，执行 `refresh` 生成向量，再使用语义或混合检索。CLI 和 MCP 默认请求 hybrid。语义功能关闭时仍可返回关键词结果。可选的 Cross-Encoder 精排默认关闭。

## 接入 Agent

在希望接入的项目目录执行下面的命令。

```bash
pwiki connect .
```

把输出中的 `pwiki` 条目合并到客户端的 `mcpServers`，然后重新连接。命令只打印配置，不写入客户端设置，也不会复制 LLM 密钥。如果项目尚未确定，省略目录，等连接后再调用 `wiki_load`。

| 任务 | 调用 | 结果 |
| --- | --- | --- |
| 首次连接 | `wiki_status` | 查看可用来源、索引状态、向量覆盖率和下一步 |
| 恢复项目 | `wiki_context`，省略 query | 优先列出任务，传 `taskId` 可接手，传 `projectOnly: true` 可直接查看决策和推荐入口 |
| 查证一个问题 | `wiki_context`，传入 query | 获得带有 sourceId、path、行号和 contentHash 的段落 |
| 扩大查找范围 | `wiki_search`，再用 `wiki_read_entry` 或 `wiki_read_chunk` | 查看更多候选和原文 |
| 保存决策 | `wiki_remember`，传入 key、decision 和原样复制的 citation | 保存经用户确认的结论、理由和引用 |
| 检查外部编辑 | `wiki_status`，传入 `checkChanges: true` | 只读列出变动，再按需执行 `wiki_refresh` |

确认来源后，Agent 可以将下列对象传给 `wiki_context`。单个知识源或已配置默认目录时可以省略 source。

```json
{
  "query": "如何验证领域知识文件已经写入？",
  "budget": 3000,
  "limit": 5
}
```

`budget` 约束原文和决策正文合计的 UTF-16 长度，元数据另计。只在指定目录内查找时，使用 `source` 和 `pathPrefix`。限定检索不会自动退回其他来源。

### 决策如何复核

| 状态 | 含义 |
| --- | --- |
| `unchanged` | 引用文件与记录时的正文哈希一致，显示保存的决策 |
| `review` | 文件内容已变，隐藏旧结论并保留原引用 |
| `unavailable` | 文件已移动、删除或暂时不可读，等待核实来源 |

每条决策关联一份文档。核对的是整份文件，即使只改动无关段落也可能触发复核。其他资料发生变化时，仍需自行判断原结论是否适用。刷新索引不会自动通过复核。确认替换已有记录时，传入最新引用和旧记录的 `revision` 作为 `previousRevision`。

更多示例见 [MCP 使用指南](mcp/README.md) 和 [CLI 命令参考](cli/README.md)。

### 标准知识使用 Skill

[pwiki](skills/pwiki/SKILL.md) 给日常使用知识库的 Agent 提供一套默认做法。用户可以直接说要解决的问题，无需指定工具或检索模式。

| 可以这样说 | Agent 应该怎么做 |
| --- | --- |
| “离线演示能直接搜吗？给我原文。” | 直接查证，区分关键词和混合检索的前提，给出文件和行号。 |
| “接着做上次的演示。先看看哪些约定还有效。” | 只取跟演示有关的决定，核对有变化的依据，再继续工作。 |
| “把已测和还没测的部分交给下一位 Agent。” | 支持纪要的服务按任务保存并回读。若当前版本缺少工具，只提供草稿。 |
| “之前说必须下载模型，离线场景也适用吗？” | 查找适用条件和例外，说明哪些有依据、哪些仍待核实。 |
| “把刚确认的离线演示方案存进 Pwiki。” | 用已核实的原文保存一项决策，回读确认。普通问答不会顺带保存。 |

接入 MCP 后，将 [skills/pwiki](skills/pwiki) 整个目录放入客户端的技能目录，保留 `references/`。以 Codex 为例，首次安装时从仓库根目录执行以下命令。已有同名目录时请先核对本地版本。

```sh
skills_dir="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$skills_dir"
test -e "$skills_dir/pwiki" || cp -R skills/pwiki "$skills_dir/"
```

重新加载技能或开启新会话，试试 `$pwiki 这个项目有哪些决定需要复核？`。Skill 独立于 npm 包，不会修改客户端连接。只支持命令行的 Agent 也可使用[同一知识库的 CLI](skills/pwiki/references/cli.md)。

## 更新与数据目录

```bash
pwiki status --check .
pwiki refresh .
pwiki refresh . --full
```

第一条命令只读检查，第二条应用变动。最后一条用于更换词典或分词器之后的完整关键词重建，日常无需执行。Pwiki 比较正文 SHA-256，不单独依赖 `mtime`，因此即使文件时间戳被复制工具保留，仍能发现正文变动。

| 变量 | 用途 |
| --- | --- |
| `WIKI_HOME` | 索引和领域笔记目录，默认 `~/.pwiki`。需要独立知识库时可分别设置 |
| `WIKI_SOURCE` | MCP 连接时同步的 Markdown 目录，使用绝对路径。它提供默认选择，其他已注册来源仍可显式指定 |
| `WIKI_MODELS_DIR` | 本地模型缓存目录，默认 `~/.pwiki/models` |
| `WIKI_MODEL_ID` | 指定嵌入模型，默认 `bge-base-zh-v1.5` |
| `LLM_API_KEY`、`LLM_API_BASE`、`LLM_MODEL` | 可选 LLM 编译配置。调用编译功能前，请确认允许将相关正文发给所选服务 |

原始 Markdown 保留在自己的目录中。Pwiki 按来源分开存放索引，专属领域笔记位于 `<WIKI_HOME>/areas/`。通过编辑器进行的修改可在会话内检查和刷新。扫描时跳过符号链接、隐藏目录和 `node_modules`。

## 选择使用方式

| 入口 | npm 包 | 主要功能 |
| --- | --- | --- |
| [Core](core/README.md) | [@llangtop/pwiki-core](https://www.npmjs.com/package/@llangtop/pwiki-core) | Node.js 引擎、检索、文档维护和项目决策 |
| [CLI](cli/README.md) | [@llangtop/pwiki-cli](https://www.npmjs.com/package/@llangtop/pwiki-cli) | 命令行检索、恢复项目、生成连接配置 |
| [MCP](mcp/README.md) | [@llangtop/pwiki-mcp](https://www.npmjs.com/package/@llangtop/pwiki-mcp) | 面向 Agent 的检索与维护工具、操作指南和提示模板 |
| [HTTP API](api/README.md) | [@llangtop/pwiki-api](https://www.npmjs.com/package/@llangtop/pwiki-api) | 为应用程序提供文档、索引、检索与管理接口 |
| [Web](webpage/README.md) | [@llangtop/pwiki-webpage](https://www.npmjs.com/package/@llangtop/pwiki-webpage) | 在浏览器中搜索、阅读、编辑 Markdown 和管理知识源 |

项目决策的保存与复核在 Core、CLI 和 MCP 中提供。Web 服务内置 HTTP 适配器，可单独启动。

```bash
npm install -g @llangtop/pwiki-webpage@1.5.0
pwiki-webpage
```

打开 [本机管理页面](http://127.0.0.1:4317/)。独立 API 默认使用 `127.0.0.1:4318`。这两个服务没有内置身份认证或 TLS，请勿直接暴露在公网。

## 从源码体验与验证

```bash
git clone https://github.com/ang-XWBWZ/Pwiki.git
cd Pwiki
npm ci
npm run demo
```

演示在临时目录复制六份 README。它会启动真实 MCP 客户端，保存示例决策，切换到全新进程，再模拟外部修改并展示复核提示。无需改动现有知识库或客户端配置。

```bash
npm run demo -- "pathPrefix 找不到结果会回退吗"
npm run build
npm test
```

`npm test` 构建五个工作区并运行 Core、MCP 和实验回归测试。设置 `PWIKI_TEST_MODELS_DIR` 指向已有 BGE 模型的上级目录后，测试还会执行本地 ONNX 推理。

- [检索和索引实现](docs/engine.md) 介绍 BM25F、工程分词、向量检索、混合排序和存储。
- [可复现实验与性能记录](experiments/resume/README.md) 说明评估方法、样本范围和局限。
- [DSH 适配器](pwiki-dsh/README.md) 在独立目录维护，不包含在以上五个 npm 工作区中。
