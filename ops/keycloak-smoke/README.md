# M2 可选验收：真实 Keycloak 26.8.3

用一次性 Keycloak realm、合成用户和 Markdown，验证 Pwiki 的实际 Docker 网关。两个 HTTPS 入口均只映射到 127.0.0.1 随机端口。网关在独立 Compose 网络内通过 Keycloak DNS 名称调用内省；它和宿主机都显式信任本次生成的 CA。没有跳过验签，没有接触现有 IdP、用户资料或生产凭据。

## 运行

需要能用 Docker 的非 root Linux 用户、Docker Compose、Node.js 22+、Python 3 和 OpenSSL。在仓库根目录：

```sh
docker build -f deploy/Dockerfile -t pwiki-mcp:local .
docker pull quay.io/keycloak/keycloak:26.8.3
bash ops/keycloak-smoke/smoke.sh
```

已经有从本分支构建的镜像时，可执行 `PWIKI_IMAGE=<镜像标签> bash ops/keycloak-smoke/smoke.sh`。启动器不自行下载镜像。退出时只清理本次 Compose 项目与临时目录；验收不打印 access token。

## 证明什么

- 真实 Keycloak 登录表单、预注册的公开客户端、授权码与 S256 PKCE。脚本只捕获一次性回调地址，不运行回调服务器。网关匿名 401 提供 OAuth 发现，发现文档指向真实测试 realm。不是用密码授权模式发令牌。
- Keycloak 向公开资源绑定真实 token。内省必须返回预期 `iss`、`sub`、有效期限、范围和两个受众：Pwiki 的完整 HTTPS URL，以及获授权的内省客户端。参见 [Keycloak 26.8.3 内省迁移说明](https://www.keycloak.org/docs/26.8.3/upgrading/)。不会关闭 Keycloak 的内省受众检查。
- 读令牌可读不可调用写工具；写令牌可通过实际 Pwiki 保存 M1 纪要，读令牌随后可恢复任务及原件引用。另一个可内省但不面向 Pwiki 的令牌被 Pwiki 拒绝；撤销项目 ACL 后下一次调用被拒绝。

这是固定 Audience mapper 路线，不声称在 Keycloak 上验证 RFC 8707 实验开关；协议客户端的 `resource` 参数由仓库的合成 OAuth 集成另行走通。不代表已用真实手机和外网验收、生产 IdP 配置或撤销已经在执行的请求。

## 三网段拟真交接

```sh
PWIKI_NETWORK_LAB=1 PWIKI_IMAGE=pwiki-mcp:local bash ops/keycloak-smoke/smoke.sh
```

在同一宿主机创建三个独立内部 Docker bridge。三个一次性 MCP SDK 客户端各只加入一个
网段，两台固定目的地的 TCP 中继透传 TLS，服务仍留在后端网段；客户端凭临时 CA 验证 HTTPS。每个客户端重新登录同一合成账号并独立交换
S256 授权码，不共享访问令牌、客户端状态或宿主机网络。笔记本角色读取原件并写纪要，
手机角色读取并追加；重建网关后，另一个工作站角色以只读范围续接，验证两条纪要和当前原件引用。
不挂真实资料，结束清理测试容器、网络和临时文件。
三段均为本机容器，未覆盖物理手机、真实 VPN／路由器、外网或不同宿主机。
