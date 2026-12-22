# npm 稳定版与源码候选版

1.7.1 的发布范围是 Core、API、CLI、MCP、Webpage 五包。普通客户端对仓库默认只读，仓库状态只返回来源 ID 和相对路径；项目入口、历史与证据随仓库迁移。根包和独立 DSH 不在五包中。**不要再次发布同一版本。**

本次发布使用 1.7.1。GitHub 上的 1.7.0 标签作为旧发布尝试保留，不移动，也不要求批准该 npm 暂存条目。
## 安装与核对

使用[快速开始](../README.md#快速开始)，长期运行见[本机生产安装](../deploy/local-web/README.md)。版本号相同并不证明归档内容相同；需要复核时逐包获取精确版本：

```sh
npm view @llangtop/pwiki-core@1.7.1 version gitHead dist.integrity --registry=https://registry.npmjs.org/
npm view @llangtop/pwiki-core dist-tags.latest --registry=https://registry.npmjs.org/
```

依次检查 `core`、`api`、`cli`、`mcp`、`webpage`；可在临时目录用 `npm pack <包名>@1.7.1` 下载归档，核对 SHA-512 和实际安装文件。GitHub main、Git 标签、npm 与本机安装分别核验；其中一项不会自动更新另一项。

## 本机安装源码候选

要验证还未发布的源码，不要把其版本号当成 npm 的 latest。先在干净 checkout 构建，再把**同一提交**的五包实际装入单独的 npm prefix。以下命令不登录、不发布、不改已有全局安装或知识库：

```sh
npm ci
npm run build
stage=$(mktemp -d)
mkdir -p "$stage/archives" "$stage/prefix"
npm pack --workspaces --pack-destination "$stage/archives"
npm install --global --prefix "$stage/prefix" "$stage/archives"/*.tgz
"$stage/prefix/bin/pwiki" --version
"$stage/prefix/bin/pwiki-curate" --help
```

要在 Linux/macOS 测试真实接入，准备一个独立 Markdown 目录/测试词，并给进程设置新的 `WIKI_HOME`；从候选 prefix 的 `bin` 使用 `pwiki start`、`pwiki connect --query`，核对返回路径与行号。Windows 的 prefix 可执行文件位于 prefix 根目录，不在 `bin/` 下。其他客户端要使用该候选时，显式指定同一 prefix 的 `pwiki-mcp`。

需要替换日常安装时，先保留旧版五包、当前 unit、技能和知识库备份。在无人写入的维护窗口安装同一组 tarball（不混用 registry 的旧依赖），核实 CLI、MCP 握手、本机 Web 和原有知识源。只有已登记服务的用户需要重启服务。失败时恢复同一组旧包和原 unit，不要用旧数据库覆盖正在写入的知识库。个人修改过的 Skill 先保存并比较；不要整个覆盖技能目录。回退及服务边界见[本机安装](../deploy/local-web/README.md)。

## 维护者：未来新版本

在独立分支手动同步根包、五包、内部依赖、lockfile 和 MCP 握手版本。先运行 `npm ci`、`npm test`、`npm run demo`、`node --test deploy/preflight.test.mjs`、`npm pack --workspaces --dry-run`，然后用隔离知识库检查真实入口。不要为发布测试操作生产数据。

确认新的精确版本可用、内容与授权无误后，发布人才运行 `bash publish.sh --publish` 或 PowerShell 的 `./publish.ps1 -Publish`。顺序为 Core → API → CLI → MCP → Webpage；遇到失败立即停下。中断后先核对已发布包的版本及完整性，仅对尚缺的单包续发，不重跑整批。发布脚本不会推送 Git 或标签。
