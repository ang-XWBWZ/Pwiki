# 仓库正文：本地受信编辑入口

`pwiki-curate` 随 MCP npm 包提供一个**独立终端命令**，不属于 MCP tools。源代码构建后也可使用 `node mcp/operator/publish.mjs`。运行环境当前为 Linux + Node 22+ + GNU `/usr/bin/cp`；不支持 Windows 编辑操作（不尝试模拟 ACL）。已测试 Linux 普通文件、UTF-8、中文路径、CRLF、文件权限模式；特殊文件系统、SELinux、额外 ACL/xattr 和多主机行为没有完整实测。

先按正常方式加载仓库，例如 `pwiki load /path/to/notes`，在同一 WIKI_HOME 下，用真实 sourceId 手工设置持久注册表 projects.json（Linux 文件权限 0600），例如：

```sh
# 保存至当前 WIKI_HOME；仅首次新建，勿覆盖已有映射。
(umask 077; set -C; printf '%s\n' '[{"sourceId":"notes-actual-id","id":"sensor","root":"projects/sensor","entry":"projects/sensor/start.md"}]' > "${WIKI_HOME:-$HOME/.pwiki}/projects.json")
```

这只声明项目归属及入口，不授予任何写权限。如果已存在 projects.json，应人工合并新映射而不是覆盖全表。可选宿主环境变量 PWIKI_PROJECT_MAP（相同 JSON 格式）优先于持久文件；坏的覆盖值直接报错，不回退。安排一个已经存在的正文和入口（或入口已链接到的专题页）。准备一个本地 UTF-8 JSON 文件，例如：

```json
{
  "sourceId": "notes-actual-id",
  "projectId": "sensor",
  "target": "projects/sensor/result.md",
  "label": "最新验证结果",
  "after": "# 验证结果\n\n这里是完整的已复核正文（包括原有需要保留的 frontmatter）。\n"
}
```

可选 `hub` 是仓库相对路径，入口必须通过普通 Markdown 相对链接直接链接它。已有正文优先，不自动新建目录、不新建或改名文章、不动其它项目。命令：

```sh
pwiki-curate plan.json
# 阅读输出中的 before/after、源、项目和变更路径。
# 只有本地操作者明确批准这一预览后，才执行：
pwiki-curate plan.json --apply <输出的token>
# 完成后主动刷新派生索引；不执行并不会丢失 Markdown。
pwiki refresh
```

成功返回 `reachable`、当前正文/导航/入口的内容哈希以及本次实际写入路径。完全相同的重放在文件仍匹配时零写入。输出里的 `refreshRequired` 指本次发生写操作后建议刷新索引，不检查已有索引是否新鲜；重放返回 false 也不保证索引已更新。可从 Markdown 直接打开正文，不依赖刷新。预览和冲突不会隐式创建里程碑、保存公共知识、调用模型或提交 Git。预览包含完整正文，不应公开或交给未授权的外部 Agent。

如果目录已改变或原审批过时，返回 `preview_changed` / `navigation_pending` 或其它失败状态，不重试盲写。重新预览当前内容，人工复核新差异后重新批准。正文已写而目录被别的编辑器抢改时，不覆盖其新目录，也不声称整项完成；若正文仍等于计划，新预览只补链接。此工作流只验证至多两跳实际的普通 Markdown 链接；Wiki 链接、HTML、无法解析的导航应手动复核，不假装理解所有知识库。真正的搜索或里程碑仍保留已有接口。

安全边界：
- 本工具不是授权服务。token 是对所见源、项目、文件快照、拟写入字节的摘要，不是密码或签名。应由受信操作者持有独立终端和本地配置，**不要把 shell、完整文件系统或工具交给不受信调用方**。已有本地 MCP 写接口与文件系统同用户能力不因本工具而获得 ACL。
- 仅在已明确登记的项目范围内更新现存普通文件，拒绝绝对/遍历/软链/多重硬链与其他登记子项目、未归属路径。物理源不能是路径别名。正文、入口和专题页均须为当前用户所有、有效 UTF-8、至多 512 KiB；计划文件需为至多 1 MiB 的普通文件，不读 FIFO/软链。
- 应用时使用共用 WIKI_HOME 的 Pwiki 写锁，重新校验预览，再按正文 → 导航逐文件 CAS；每写下一份文件前重新检查项目根、入口和所有嵌套排除范围，登记变化立即停止剩余写入。Linux GNU cp 显式请求复制 mode/ownership/xattr，失败则停止；在同目录私有临时目录生成替换文件并逐文件 rename，读回确认。不是多文件事务，不抵御有本地同用户写权的恶意进程或两个不同 WIKI_HOME 对同一仓库的竞争；不能声称抵御任意不合作编辑器的 TOCTOU，也不保证断电级耐久性。应避免其它写者同时编辑这几篇文章。

构建后独立回归：`node --test ops/repository-content/operator.test.mjs`；试验路径全是临时合成目录，无真实笔记或生产服务。
