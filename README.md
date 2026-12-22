# Pwiki

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

**让下一位 Agent 接得上项目，也查得到依据。**

Pwiki 是本机优先的 Markdown 知识库。用关键词找到原文、文件和行号；把进度、决定和依据留给下一次会话。工作结束后，里程碑完整归档，随时可以回看，但旧结论不会自动混入当前检索。

[快速开始](#快速开始) · [本机里程碑](#本机里程碑) · [接入 Agent](#接入-agent) · [Docker 自托管](#docker-自托管) · [源码与验证](#源码与验证)

> Local-first Markdown knowledge for people and AI agents. Find cited evidence, continue the right task, and open archived work when you need it.

## 快速开始

需要 Node.js 22 或以上版本。**1.7.1 将项目入口、里程碑和交接元数据随仓库保存。无需克隆代码仓库。**

普通 Agent 和 Web/API 默认对仓库只读。状态不返回物理路径，日常操作使用来源 ID 和相对路径。旧里程碑先按[备份和迁移说明](docs/milestone-l1.md)迁移，不把旧目录当缓存删除。文件版本和回收站、多端并发同步不在本版范围。

| 我想做什么 | 入口 |
| --- | --- |
| 马上查自己的 Markdown，并保存基础交接记录 | 安装 npm 稳定版 |
| 浏览里程碑、归档时间线和范围检索 | 安装正式 Web 包，打开本机控制台 |
| 让 Agent 查证或恢复进度 | 配置本机 stdio MCP；需要远程调用时看 Docker 方案 |

### npm 稳定版：先找到一条原文

```sh
npm install -g @llangtop/pwiki-cli@1.7.1 @llangtop/pwiki-mcp@1.7.1
cd /path/to/your/markdown-project
pwiki load .
pwiki search "项目中确实存在的词" -k --source .
```

`load` 后关键词立即可用，不需要 API Key 或下载模型。想接续已记录的任务，可运行 `pwiki resume --source .`；需要原文和出处，用 `pwiki context "项目如何构建" -k --source .`。

### 打开正式版 Web 工作台

```sh
npm install -g @llangtop/pwiki-webpage@1.7.1
pwiki-webpage --host 127.0.0.1 --port 4317
```

打开 [http://127.0.0.1:4317/](http://127.0.0.1:4317/)，在「控制台」选择项目。本机长期使用可按[单用户生产安装](deploy/local-web/README.md)配置登录自启、禁用网页管理来源并检查健康。首次用命令行查证可直接运行：

```sh
pwiki start "/path/to/your/markdown-project" --query "项目中确实存在的词"
```

## 换机与备份

**备份仓库，不备份索引当原文。** 停止写入后复制整个 Markdown 仓库，包括附件、项目入口清单 `pwiki.projects.json` 和隐藏目录 `.pwiki/`。在新环境用 `pwiki load <新路径>` 重建关键词索引。正文、项目入口、里程碑及其证据、交接和决策回执随仓库恢复；凭据、客户端配置与模型缓存另行设置。旧版独存于 home 的记录要先迁移。整仓迁移不等于多端同时写入或合并 SQLite。

## 本机里程碑

**继续工作 → 关闭并归档 → 在时间线上找回。**

- **接续。** 默认只看所选项目中未关闭的里程碑。工作记录可以直接写 Markdown；要当作验收依据的内容，再绑定版本可核对的原文。
- **关闭。** 可以按完成、转交或取消归档。未完成项可以转到后续里程碑，旧记录依然保留。验收依据变了，先复核，不能照旧标完成。
- **回看。** 时间线按日期和工程筛选。点开一次归档，按当时保存的版本核对完整记录和已留存的原文，而不是把现在的文件当旧原件。
- **限定范围。** 当前工作与归档分开检索，可以只查选中的里程碑。没找到不会偷偷搜别处。两个里程碑共用一份原件时，关闭其中一个不会把另一个的合法依据藏掉。

例如，去年某次导入验收引用的重试上限是 3 次，今天已改成 2 次。归档仍解释当时为何使用 3 次；当前依据要到现行原文核对。两者不互相覆盖。

里程碑目前只开放给本机 Web 和本机 stdio MCP。它不是普通 Markdown 的通用版本历史，也不包含多端离线同步。详见 [使用与验收](docs/milestone-l1.md)。

## 接入 Agent

稳定版在项目目录运行 `pwiki connect .`，把生成的 `pwiki` 条目合并到客户端的 `mcpServers`，然后重连。生成配置不改客户端设置，也不复制 API Key。

正式版可以直接验证一条真实引用：

```sh
pwiki connect "/path/to/your/markdown-project" --query "项目中确实存在的词"
```

这会启动真实的本机 MCP 会话。把配置加入客户端后，再问一次自己的文档，看到原文和行号才算客户端也已接通。只在明确传入 `--write /path/to/client.json` 时写入严格 JSON 配置：保留其他设置，备份已存在的配置，不覆盖不同的 Pwiki 条目。TOML 和 JSONC 手动合并。

| 可以对 Agent 说 | 应该发生什么 |
| --- | --- |
| “这次用的是哪条规则？给我原文。” | 返回带出处的段落；依据不足就说明，不猜。 |
| “继续上次的导入测试。” | 只恢复相关工作；有多个候选就先澄清，不凭最近更新时间猜。 |
| “只查上个月关闭的导入里程碑。” | 明确进入历史范围，不把找到的旧结论当现行事实。 |
| “把这次结果交给下个 Agent。” | 只在明确授权后保存，再回读确认。 |

想让同事不用 Pwiki 也能接手？见[项目入口与仓库整理](docs/repository-content.md)：同一仓库可标出多个项目入口，里程碑记进度，正文留在仓库。

可选安装 [Pwiki Skill](skills/pwiki/SKILL.md)。将整个 `skills/pwiki/` 目录放入客户端的 Skill 目录，并保留 `references/`。Skill 不替代 MCP 连接，也不授予写入权限。入口与参数见 [MCP 指南](mcp/README.md)、[CLI 指南](cli/README.md)和[首次接入验收](docs/onboarding.md)。

### 可选：语义和混合检索

```sh
npm install -g @huggingface/transformers@^3  # 与 Pwiki 使用同一个 npm prefix
pwiki setup
pwiki refresh .
pwiki search "怎样从上次的工作继续" -s --source .
```

先加载，再启用模型并刷新向量，语义和混合检索才能使用向量结果。不开启模型时关键词仍能用。1.6.0 将推理运行库设为可选依赖；已有向量或模型权重不等于已经安装 JavaScript 运行库。详见[首次接入](docs/onboarding.md)。

## Docker 自托管

[HTTPS MCP 部署](deploy/README.md)与[离线工作节点](ops/README.md)可分别使用。网关使用 HTTPS、外部身份提供方及项目授权；入库、OCR 和向量任务可由独立节点运行。OCR 建议稿在复核前不进入普通检索。

**远程调用一个网关不等于两端离线副本同步。** 本机 Web、独立 HTTP API 和新的里程碑端点不应直接暴露到公网；远程 HTTP MCP 是另一个授权入口。Docker 拟真验收不代替实体手机跨网验收。

## 数据放在哪里

仓库是正文来源。Markdown、图片、文件、整理后的知识和项目决策写进指定仓库；附件保留原件，由正文相对链接。新版里程碑事务及归档保存在该仓库的 `.pwiki/milestones-v2.sqlite3`。索引和模型缓存可放 `WIKI_HOME`（默认 `~/.pwiki`）；旧里程碑、决策和纪要仍可能只有本地副本，不能当缓存删除。见[归档与备份边界](docs/milestone-l1.md#使用与边界)。`WIKI_SOURCE` 只设定本机默认来源，不是权限隔离；`WIKI_MODELS_DIR` 可指定本地模型缓存。

## 源码与验证

```sh
npm test
npm run demo
```

演示使用临时目录和真实 stdio MCP，不改现有知识库。设置 `PWIKI_TEST_MODELS_DIR` 指向已有 BGE 模型的上级目录，可运行本地语义验证。真实浏览器、断网容器和复现命令见[里程碑验收](docs/milestone-l1.md#实测结果)。

## 许可证 / License

本仓库自本次许可变更起，对有权授权的 Pwiki 原创内容采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。保留一般开发者使用、修改与分发的宽松授权，但不向 Anthropic 及协议定义的排除方授予许可。独立用户的自身用途按协议第 2(c) 节处理。第三方组件保留各自的许可证，旧版本已经合法授予的权利不被追溯撤销。本协议属于源码可见许可，并非 OSI 认可的开源许可证。

Original Pwiki material is licensed under MITNC-1.0 from this change onward, subject to rights held by its copyright holders. Third-party licenses and previously granted rights remain intact. See [LICENSE](LICENSE) for the full terms and [the upstream license](https://github.com/the-shop/mitnc) for its origin.

[Core](core/README.md) · [CLI](cli/README.md) · [MCP](mcp/README.md) · [HTTP API](api/README.md) · [Web](webpage/README.md) · [检索引擎](docs/engine.md) · [路线图](docs/milestones.md) · [独立 DSH 适配器](pwiki-dsh/README.md)
