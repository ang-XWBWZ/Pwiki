# Pwiki M2 Docker 自托管

这一目录封装已有的 HTTPS Streamable HTTP 入口，保留仓库原有的本地 stdio。默认只发布到宿主机 `127.0.0.1`。不会启动身份提供方或发布公开端口；外部 OAuth 是管理员配置，仓库里的合成身份只用于测试。

## 第一次使用：先跑示例，再接真实项目

只为同机 Agent 查笔记时，走 [本地 stdio 快速安装](../README.md#快速安装)，不需要 Docker、证书或身份提供方。需要自托管 HTTPS 时，在 Linux 或 WSL 中用普通用户、从仓库根目录跑：

```sh
docker build -t pwiki-mcp:local -f deploy/Dockerfile .
bash deploy/smoke.sh
```

这条演练使用合成笔记和临时证书，不碰你的项目或身份提供方，也不向局域网开放。成功后再配置真实证书、OAuth 与独立项目目录，不要把冒烟测试的身份配置拿来部署。依赖和覆盖场景见 [本机 Compose 冒烟](#3-本机-compose-冒烟)。

## 1. 构建镜像

在仓库根目录执行：

```sh
docker build --pull -t pwiki-mcp:local -f deploy/Dockerfile .
```

镜像用锁文件安装依赖、构建 MCP 和 Core，只将运行所需文件复制到最终镜像。原件、索引、备份、私钥、环境文件和 Git 历史不进入构建上下文。没有 Buildx 的旧环境可暂时用 `DOCKER_BUILDKIT=0 docker build …`。管理员可用 `--build-arg NODE_IMAGE=node@sha256:…` 固定已核验的 Node 24 Bookworm Slim 摘要。

## 2. 准备三个独立目录

将 [Docker 服务器模板](server.example.json) 复制到凭据目录并命名为 `server.json`，修改其中的身份提供方、文件名和客户端地址。按 [M2 部署说明](../mcp/remote/README.md) 写 `access.json`。不要把真实密钥写进模板或命令行。目录不能互相嵌套，来源和凭据在容器里只读，数据目录持久化。

| 宿主机变量 | 容器路径 | 内容 |
| --- | --- | --- |
| `PWIKI_PRIVATE_DIR` | `/etc/pwiki` | `server.json`、ACL、OAuth 客户端密钥文件和 TLS 证书/私钥 |
| `PWIKI_SOURCE_DIR` | `/srv/pwiki/sources` | 每个项目的原件目录，如 `notes/` |
| `PWIKI_DATA_DIR` | `/srv/pwiki/state` | 每个项目的数据目录，如 `notes/` |

- 示例 `sourcePath` 和 `dataDir` 分别使用 `/srv/pwiki/sources/notes` 和 `/srv/pwiki/state/notes`，而不是宿主机路径。格式参见 [M2 部署说明](../mcp/remote/README.md)。
- 私钥、内省密钥和 ACL 用 `0600`。让运行用户拥有对应文件、可读取目录并能写入数据；不使用 root UID。三个目录最好放在仓库之外。
- 背后的 OAuth 提供方需要 HTTPS 内省，能返回精确的 `iss`、完整的 `aud`（含 `/mcp`）、`sub`、`exp` 与 `scope`。本镜像不内置生产 IdP。不应绕过 TLS 验证；私有 CA 可用 `PWIKI_CONTAINER_EXTRA_CA=/etc/pwiki/ca.pem` 添加，仅此容器信任该 CA。手机和桌面还需要各自信任发布端证书。
- 将 `resourceUrl` 写为客户端真实访问的地址，例如 `https://127.0.0.1:8443/mcp`，并确保 TLS 证书含对应 SAN。默认局域网和手机不能访问本机回环地址。不要将监听改为 `0.0.0.0`。先启用明确授权的私网通道或 VPN HTTPS 网关，再把外部规范 URL、TLS 和 IdP 受众统一到该私网域名。
- 容器进程只绑定唯一 Docker 桥接 IPv4 的 8443 端口；入口覆盖 JSON 中的 bindHost/bindPort。Compose 单独控制宿主机发布端口，默认回环，不能传任意宿主机发布地址。生产测试请用普通项目之外的示例数据。
- 轮换 ACL 用同目录原子替换；绑定目录让容器能看到新文件。更换 TLS / 内省客户端密钥后重启容器。保持容器内的源路径不变才能恢复既有引用。

```sh
export PWIKI_UID="$(id -u)" PWIKI_GID="$(id -g)"
export PWIKI_PRIVATE_DIR=/absolute/path/to/private
export PWIKI_SOURCE_DIR=/absolute/path/to/sources
export PWIKI_DATA_DIR=/absolute/path/to/state
node deploy/preflight.mjs
docker compose -f deploy/compose.yml up -d --no-build
docker compose -f deploy/compose.yml port pwiki 8443
```

预检从宿主机检查挂载目录是否重叠、当前用户能否访问、密钥文件所有者与权限、证书 SAN/有效期、镜像和 Compose 配置。不启动容器，不读取 OAuth 密钥正文，不联系身份提供方。只检查本地配置时加 `--config-only`。请以和 `PWIKI_UID` 相同的非 root 用户执行；绑定目录内的配置路径使用普通目录和文件，不用符号链接。预检通过不代表证书链被客户端信任、Docker 用户映射一致、OAuth 正常或端口已绑定，这些要在启动后验证。

无令牌的 MCP POST 请求应得到 401 和 `WWW-Authenticate`，用于标准 OAuth 发现。看到容器启动不等于真机验收完成。

## 可选：接入私有 Keycloak

如果已有 Keycloak，可按 [Keycloak 的 MCP 说明](https://www.keycloak.org/securing-apps/mcp-authz-server) 为桌面和手机预注册各自的公开客户端，启用授权码流程与 S256 PKCE，配置各自的精确回调地址。单独注册支持内省的机密客户端给 Pwiki，不与桌面或手机共用密钥。以 [Keycloak OIDC 发现文档](https://www.keycloak.org/securing-apps/oidc-layers) 中返回的 realm issuer 和 introspection endpoint 为准。

Keycloak 文档把 RFC 8707 的 `resource-indicators` 标为实验功能。按实际版本确认兼容性：开启时配置资源服务器客户端的 `resource_url`，该值必须是 Pwiki 完整的 `resourceUrl`；关闭时可按官方文档给 `pwiki:read` / `pwiki:write` 配置 Audience mapper，但这只是该提供方的兼容方式，不能当作通过 RFC 8707 验收。生产上线前实际检查正常令牌的内省包含所需字段，错误受众返回 401、撤销后当次测试令牌不再放行。不要把真实 token 或内省结果写进报告。

## 3. 本机 Compose 冒烟

依赖 Docker Compose、Node、Python 3、curl 和 OpenSSL。在仓库根目录、普通用户下执行：

```sh
PWIKI_IMAGE=pwiki-mcp:local bash deploy/smoke.sh
```

测试新建专用 Compose 项目、临时证书、两个合成令牌、原件和备份状态。只发布随机回环端口，无需真实凭据。它验证匿名 401、受信任 TLS、内省读写、非 root 和重建容器后的纪要恢复。测试退出时关闭自己启动的容器，不清理其他项目。完整 OAuth 发现与 PKCE 由仓库本机集成测试覆盖；真实 IdP 与手机跨网仍须按部署说明实测。

如另建了本地 worker 镜像，可同时设置 `PWIKI_WORKER_E2E_IMAGE=<标签>`。冒烟测试还会让 worker 入库生成 Markdown，并通过正在运行的 HTTPS 网关搜索原文，不重启网关。

参考：[Docker 端口发布](https://docs.docker.com/engine/network/port-publishing/) · [Compose 服务配置](https://docs.docker.com/reference/compose-file/services/) · [多阶段构建](https://docs.docker.com/build/building/multi-stage/) · [Node 私有 CA](https://nodejs.org/api/cli.html#node_extra_ca_certsfile)。
