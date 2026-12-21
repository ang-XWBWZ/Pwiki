# 本机生产工作台（Linux，单用户）

适用于已建立知识库的单用户工作站。**不是互联网服务**：Web 编辑器和本机 MCP 都拥有当前用户权限。不要将本页端口映射到局域网、公网或反向代理；多人远程访问使用[独立的 HTTPS MCP 网关](../README.md)。

## 安装和检查

以下 npm 命令安装正式版。要部署 Git 的 1.7.0-rc.1，请先按[源码候选说明](../../docs/npm-release.md#本机安装源码候选)在独立 prefix 验证同一组包，生产升级前保留旧版。不要混合不同版本的 core、API 和 Web。预览脚本会显示实际检查到的版本，已有不同的 unit 不会被静默替换。

1. 在知识库所有者的终端确认 Node ≥22、`pwiki --version`，以及 `pwiki status` 的来源正确。默认数据目录为 `~/.pwiki`。已安装的五包和 npm 正式包内容相同则无需重装。新装时用同一个 npm prefix：

   ```sh
   npm install -g @llangtop/pwiki-core@1.6.0 @llangtop/pwiki-api@1.6.0 @llangtop/pwiki-cli@1.6.0 @llangtop/pwiki-mcp@1.6.0 @llangtop/pwiki-webpage@1.6.0
   ```

2. 关键词不需要推理依赖。要用已有向量模型，请在同一 prefix 安装 `@huggingface/transformers@^3`。不要为升级或启动 Web 运行全库重建，更不要删除 `WIKI_HOME`。导入新目录时才按[快速开始](../../README.md#快速开始)操作。
3. 从本仓库运行 `bash deploy/local-web/install-user-service.sh --preview` 检查 unit，再运行同一命令的 `--install`。脚本需要 systemd 用户会话、ss、curl 和 npm；只绑定 127.0.0.1，默认 4319（可用 `PWIKI_WEB_PORT` 指定空闲端口）。启动健康后才启用登录自启；不启用系统级开机或 linger，不改防火墙、已有服务、知识源和客户端配置。重复运行仅接受完全一致的 unit。为防止路径转义错误，包含空格、非 ASCII 字符或其他特殊字符的路径须手动审查和配置。
4. 打开 <http://127.0.0.1:4319/>。此配置下，网页可以查询、阅读已加载资料和维护本机里程碑。它不允许通过网页增删知识源、编辑 Markdown 条目、管理知识区或更换模型。要修改原文，可使用本地编辑器或原配置的 stdio MCP。里程碑仍可写，所以不要将此配置当成只读服务。没有自动启用远程同步或经验视角。

```sh
systemctl --user status pwiki-web.service
journalctl --user -u pwiki-web.service -n 30
curl --fail --silent http://127.0.0.1:4319/api/v1/status
```

## 升级与回退

- unit 固定实际 Node 和 `dist/server.js` 绝对路径，不依赖桌面登录 shell。更换 NVM 的 Node 版本后重新审查路径，再切换 unit。
- 升级前保存旧包精确版本，核对 `npm view <包>@<版本> dist.integrity`。另行备份 Markdown 原件、领域文件、配置及里程碑数据库。停写后备份，或使用 SQLite 一致性备份；不要仅拷贝正被写入的 SQLite 主文件，也不应同步 WAL。
- 回退服务层：`systemctl --user disable --now pwiki-web.service`。这不删除知识库。需要退包时先在隔离目录验证兼容性，不要让旧版本在新库上尝试写入。可随时使用已验证 CLI 和 stdio MCP。
- 默认服务只复用本地模型，不自动下载权重；新模型的显式准备在交互式 CLI 中完成。多人部署、实体跨网、外部身份提供方及多端离线冲突不是本安装的验收范围。
