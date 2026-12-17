# npm 发布 1.5.0

GitHub 的 main 和 npm 发布是两步。npm 尚未发布时，安装用户继续使用 1.4.0。

在干净的 1.5.0 checkout 安装依赖后，先跑 `npm test`、`npm run demo` 与
`npm run verify:roadmap`。不想改本机全局安装时，用临时目录打包与安装验收：

```sh
pack=$(mktemp -d)
npm pack --workspaces --pack-destination "$pack"
```

确认官方 registry 上目标版本仍未占用，然后由发布人自己执行：

```sh
bash publish.sh --publish
```

Windows PowerShell：`./publish.ps1 -Publish`。脚本不改版本、不提交 Git、不建标签。
它按 Core → API → CLI → MCP → Webpage 发布到官方 npm registry，
遇到失败立即停，保留 npm 的登录和二次验证提示；独立 DSH 不发布。

如果在中间停住，先用 `npm view @llangtop/pwiki-<工作区>@1.5.0 version --registry=https://registry.npmjs.org/`
逐个核对。确认缺失后，按顺序只续发缺失的包：

```sh
npm publish -w <工作区目录> --access public --registry=https://registry.npmjs.org/
```
