# Pwiki M2：个人自托管 MCP

保留原有 stdio 入口。本目录增加独立 HTTPS 入口，使用仓库锁定的 MCP SDK 和无状态 Streamable HTTP（SDK 1.29.0 最新协商版本为 `2025-11-25`；不宣称兼容路线图曾引用的 `2026-07-28`）。只开放查询、读取和任务纪要，不开放任意目录注册、模型设置、原件写入或已有决策的审批。

## 先本机验收

Node.js 22+、测试需要 OpenSSL。在已安装依赖的仓库执行：

```sh
./node_modules/.bin/tsc -b cli mcp
node --test mcp/remote/test/*.test.mjs mcp/test/agent.test.mjs \
  experiments/resume/resume.test.mjs experiments/shared-domain/*.test.mjs
```

HTTPS 集成测试生成临时 CA，由测试客户端显式信任，不关闭证书校验。两个同名项目、MCP 发现、本地合成 OAuth 内省、读写权限、撤权、服务重启和无索引备份恢复均由自动化验证。这不是手机与外网验收。

## 配置一台个人主机

1. 用独立、非 root 账号运行，目录只放获准共享的 Markdown。每个项目单独配一个原件目录和一个数据目录，不允许相互嵌套或共享。保持源目录在重启、备份和恢复后使用同一绝对路径。
2. 绑定一个明确的地址。默认回环；只有计划让手机连接时才将 `allowNonLoopback` 设为 `true`，并指定私网接口的地址和端口。不能绑通配地址。建议只走私有 VPN，先用样例项目，不要直接暴露完整知识库。配置防火墙后再做跨网验收。
3. 用手机和电脑都信任、且与 `resourceUrl` 主机名匹配的 TLS 证书。让 OAuth 提供方为该精确资源 URL 发 access token，启用 `pwiki:read` 和按需 `pwiki:write`，给 Pwiki 一套专用的 HTTPS 内省客户端凭据，支持 `client_secret_basic`。客户端的交互登录应使用 Authorization Code + PKCE；分别核对两端的实际客户端版本、注册方式与回调 URL。Pwiki 不签发令牌，也不替 OAuth 提供方注册客户端。
4. 内省必须给出 `active: true`、与配置完全相同的 `iss`、包含完整 MCP URL 的 `aud`、`sub`、未来的 `exp` 和空格分隔的 `scope`。身份提供方若缺少这些字段，先修配置，不能降低校验。每次请求重新内省并读本地 ACL；服务出错拒绝请求，不从缓存放行。一次已通过授权的在途调用不保证被取消。
5. 复制下面的示例为服务配置。JSON 中只写凭据文件的路径；不要往代码、聊天、历史命令或配置 JSON 填入真实密钥。密钥、客户端密钥文件和 ACL 在 Unix 上使用 `0600`，并置于任何索引目录之外。证书链文件可以只读。用服务监督器管理日志和重启，不记录请求正文、令牌或原件。
6. 当前个人版按 OAuth 主题分配项目。一个账号的桌面端和手机端若使用同一个主题，令牌应分别发放、作用域可不同；再次通过 ACL 移除主题则两端都失权。要单独撤掉一台设备，撤销该设备的令牌/会话并确认内省即时反映撤销。只有一条项目授权时可省略项目。若配置了多条，需要客户端对每次请求发送 `Pwiki-Project: <项目 ID>`，且该主题必须在 ACL 中拥有对应项目授权；未选或跨授权均拒绝。不能设置自定义请求头的客户端应使用单项目身份。项目角色是 `read` 或 `write`；写入还要同时具备令牌范围以及客户端明确声明用户授权。纪要作者来自服务侧 ACL。

```json
{
  "resourceUrl": "https://pwiki.private.example:8443/mcp",
  "bindHost": "127.0.0.1",
  "bindPort": 8443,
  "allowNonLoopback": false,
  "refreshIntervalSeconds": 30,
  "tls": { "certFile": "/srv/pwiki/tls/fullchain.pem", "keyFile": "/srv/pwiki/tls/key.pem" },
  "oauth": {
    "issuer": "https://id.private.example/issuer",
    "introspectionUrl": "https://id.private.example/issuer/introspect",
    "clientId": "pwiki-resource",
    "clientSecretFile": "/srv/pwiki/private/introspection.secret"
  },
  "accessFile": "/srv/pwiki/private/access.json",
  "projects": [
    { "id": "notes", "dataDir": "/srv/pwiki/state/notes", "sourcePath": "/srv/pwiki/sources/notes" }
  ]
}
```

`access.json` 示例：

```json
{
  "grants": [
    { "subject": "owner-sub-from-issuer", "projectId": "notes", "role": "write", "author": "Matthew" },
    { "subject": "viewer-sub-from-issuer", "projectId": "notes", "role": "read" }
  ]
}
```

启动：

```sh
node mcp/remote/server.mjs /srv/pwiki/private/server.json
```

匿名出现带 `resource_metadata` 的 HTTP 401 属于预期；元数据 URL 在 `/.well-known/oauth-protected-resource/mcp`。只允许匹配的 Host，拒绝其他站点的 Origin；本版不做浏览器跨站 CORS。现有进程只允许一台网关接管一个项目数据目录；非协同编辑器和多网关同时写不在保证范围。

## 共用 Skill

接入后先用 `wiki_status({})` 和工具发现。状态中的 `deployment: "remote"`、
`capabilities` 与 `canWrite` 说明此连接的参数与能力。网关绑定项目、作者，客户端不传
顶层 `source`、`author` 或 `mode`；作为引用的 `reference.sourceId` 必须保留。
查决策用 `wiki_context({projectOnly:true})`。记录纪要仅在明确授权后传
`authorization:"user"`，并要求当前连接实际公布 `wiki_checkpoint`。
更多示例见 [部署参数对照](../../skills/pwiki/references/deployments.md)。

## 真机验收与恢复

- 先用样例 Markdown，在电脑 Agent 通过真实 OAuth 写一条有引用的 checkpoint。记下快照 ID。
- 手机断开电脑所在 Wi-Fi，保持私网通道，登录同一项目的只读身份，用 `wiki_context` 找到任务，再读快照和原文。确认 checkpoint 不在只读工具列表。
- 另一个项目用同名文件和任务，确认搜索、上下文及历史不混入。改动原件后，旧快照应提醒复核。
- 运行中用同目录的新文件原子替换 ACL 删除测试授权；旧会话下一次调用应被拒。撤掉设备令牌则应返回未认证。
- 停掉服务，在停写窗口备份各项目原始 Markdown、数据目录中的 `config.json`、`.checkpoints`、`areas`，以及可信服务配置和 ACL。证书私钥与 OAuth 密钥应单独加密保存；不要把备份放进共享源目录。用独立恢复目标上恢复相同的原件绝对路径，数据目录可为空；先恢复配置/交接/决策，不恢复索引。重启时会重建关键词索引。复查任务、原件的修订值和隔离权限。不要覆盖唯一的生产副本做演练。
- 记下部署地址、两端客户端及协商版本、网络条件、令牌撤销后的观察结果、恢复前后快照 ID。禁止写入令牌或私有文档内容到报告。

协议参考：[MCP 授权](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [RFC 7662](https://www.rfc-editor.org/rfc/rfc7662.html) · [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html)。


服务默认每 30 秒由本地后台刷新关键词索引，无需重启即可检索授权目录的新稿件；设为 0 可关闭。不会生成向量或开放远程刷新工具。
