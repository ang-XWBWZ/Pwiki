# npm 发布准备：1.6.0

**这是待发布版本。GitHub 代码合并、本机安装和 npm 发布是三件事。** npm 稳定版仍是 1.5.0，直到发布人完成以下步骤。1.6.0 包含本机 Web/MCP 里程碑、归档时间线及范围检索；不包含生产多端同步。

## 先验证，再由发布人执行

从目标源码分支 `dot/pwiki-npm-1.6.0-prep` 的干净工作目录运行：

```sh
npm ci
npm test
npm run demo
node --test deploy/preflight.test.mjs
npm pack --workspaces --dry-run
```

确认根包、五个工作区、内部依赖及 MCP 握手均为 `1.6.0`。在官方 registry 核对五个目标包的 **精确版本**；如果某个版本已存在，先确认是本次发布的内容，不能重传或换版本覆盖。只读查询失败不能当作版本空缺。

确认五包的 1.6.0 均未占用后，发布人自己执行：

```sh
bash publish.sh --publish
```

Windows PowerShell：`./publish.ps1 -Publish`。脚本从同一工作目录构建并按
Core → API → CLI → MCP → Webpage 顺序发布到官方 npm registry，不改版本、不建标签、不推 GitHub。
若认证、2FA 或某个包失败，立即停下，保留 npm 的交互提示。根包是 private，独立 DSH 不发布。

## 如果只成功发布了一部分

逐个核对：

```sh
npm view @llangtop/pwiki-core@1.6.0 version --registry=https://registry.npmjs.org/
```

把包名依次换成 `pwiki-api`、`pwiki-cli`、`pwiki-mcp`、`pwiki-webpage`。确认缺失后，只按依赖顺序续发缺失工作区，不从头再运行整批脚本：

```sh
npm publish -w <工作区目录> --access public --registry=https://registry.npmjs.org/
```

完成后分别核对五包的精确版本及 `dist-tags.latest`，再单独决定是否推送版本提交与 Git 标签，以及何时将 README 的稳定版示例更新为 1.6.0。
