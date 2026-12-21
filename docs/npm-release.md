# npm 正式版本 1.6.0

1.6.0 已在官方 npm 发布；Core、API、CLI、MCP、Webpage 的 `gitHead` 均为 `938412971327ab090925117862023d30d6b1a83b`。这版包含本机里程碑、归档时间线和范围检索，不含生产多端离线同步。根包和独立 DSH 不在五包中。**不要再次发布相同版本。**

## 安装与核对

使用[快速开始](../README.md#快速开始)，长期运行见[本机生产安装](../deploy/local-web/README.md)。版本号相同并不证明归档内容相同；需要复核时逐包获取精确版本：

```sh
npm view @llangtop/pwiki-core@1.6.0 version gitHead dist.integrity --registry=https://registry.npmjs.org/
npm view @llangtop/pwiki-core dist-tags.latest --registry=https://registry.npmjs.org/
```

依次检查 `core`、`api`、`cli`、`mcp`、`webpage`；可在临时目录用 `npm pack <包名>@1.6.0` 下载归档，核对 SHA-512 和实际安装文件。GitHub main、Git 标签、npm 与本机安装分别核验；其中一项不会自动更新另一项。

## 维护者：未来新版本

在独立分支手动同步根包、五包、内部依赖、lockfile 和 MCP 握手版本。先运行 `npm ci`、`npm test`、`npm run demo`、`node --test deploy/preflight.test.mjs`、`npm pack --workspaces --dry-run`，然后用隔离知识库检查真实入口。不要为发布测试操作生产数据。

确认新的精确版本可用、内容与授权无误后，发布人才运行 `bash publish.sh --publish` 或 PowerShell 的 `./publish.ps1 -Publish`。顺序为 Core → API → CLI → MCP → Webpage；遇到失败立即停下。中断后先核对已发布包的版本及完整性，仅对尚缺的单包续发，不重跑整批。发布脚本不会推送 Git 或标签。
