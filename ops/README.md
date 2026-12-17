# Pwiki 的 Docker 工作栈

M2 HTTPS 网关与 M5 CPU worker 分开运行。停掉 worker 不影响入队后的原件保管或已有资料检索。worker 无网络、不发布端口；M4 默认关闭，开启后仍只生成待复核副稿。

## 构建与演练

在仓库根目录，根据 Docker 安装情况使用 BuildKit 或经典构建器：

```sh
docker build -t pwiki-mcp:local -f deploy/Dockerfile .
docker build -t pwiki-worker:local -f worker/Dockerfile .
PWIKI_IMAGE=pwiki-mcp:local PWIKI_WORKER_E2E_IMAGE=pwiki-worker:local bash deploy/smoke.sh
```

冒烟走同一条真实链路：未启动 worker 时把合成文件登记并保留原件，启动断网的 worker 生成 Markdown，正在运行的 HTTPS 网关自动检索新内容；再处理合成扫描件，确认只产生需要人工复核的 OCR 结果。使用临时 CA、合成 OAuth、随机回环端口。M2 的真实电脑/手机及真实 OAuth 登录仍需要指定私网环境后验收。

## 发布前验收

`npm test` 保留原有 Node 开发入口；Linux 或 WSL 上用 `npm run verify:roadmap`
统一检查 Core、两种 MCP、入库、OCR 和队列。设置
`PWIKI_REQUIRE_RELEASE_SMOKES=1` 后，该命令会要求本机模型、OCR 测试资料和
三套 Docker 烟测参数，避免因漏配而跳过。参数示例见
[路线图验收记录](../docs/roadmap-verification.md)。验证入口不执行发布，也不更改
已有的 npm 发布脚本。

## 部署布局

1. 按 [HTTPS 镜像说明](../deploy/README.md) 配置身份、TLS 和项目；先使用示例资料。默认不对局域网和公网监听宿主机端口。
2. 按 [worker 说明](../worker/README.md) 以与容器一致的用户登记 worker，将凭据保存为只读文件挂载。创建队列和归档文件夹，区分管理员导入路径与运行时卷；worker 不挂输入目录。
3. 设定 `PWIKI_QUEUE_DIR`、`PWIKI_ARCHIVE_DIR`、`PWIKI_WORKER_CREDENTIAL_FILE` 为绝对路径，worker 默认 ID `cpu-a`、授权域 `personal`。让 HTTPS 网关的 `PWIKI_SOURCE_DIR` 只指向 `$PWIKI_ARCHIVE_DIR/personal/markdown` 并在服务器 JSON 中设置该项目的 `sourcePath` 为 `/srv/pwiki/sources`。请先创建此目录。不要把整个归档或队列挂入网关。
4. 用 `docker compose -f deploy/compose.yml -f ops/worker.compose.yml --profile worker up -d` 启动原生入库。需要本地 OCR 时选 `--profile ocr` 替换 `--profile worker`，设置 `PWIKI_OCR_LANG`（例如 `chi_sim+eng`），且在对应入队命令加同样的 `--ocr-lang`。同一凭据不要同时启动两个 profile；用不同 worker 身份或停掉旧 profile。只有合适的任务版本才会被领取。
5. 网关默认最多等一个刷新周期（30 秒）看到新稿件，刷新期间不阻塞保存已经接受的原件。OCR 副稿不会自动进入索引；复核后以人工稿按授权流程入库。
6. 备份时先停写，SQLite 队列及归档要作为一个恢复集；保护并单独管理密钥。真机手机应走已授权专用 VPN；不把 Pwiki 或身份提供方直接暴露在公网。

当前 worker 使用单机 SQLite，适合一台 Docker 主机上的独立进程，不把 SQLite 放到共享网络卷。跨主机安全租约、GPU 调度、长驻模型卸载仍是后续方案，不视作 Docker 本地队列已经验证的能力。

## 独立向量 worker

如需向量，先用本机已有的可信 q8 ONNX 模型，核对模型与 tokenizer 的哈希。单独构建 `worker/Dockerfile.vector`，不要给原生网关或 OCR worker 强制装模型。配置范例、版本键和断网验证命令在 [worker 文档](../worker/README.md#可选本地向量计算)。

- Compose 增加 `-f ops/worker-vector.compose.yml --profile vector`，设置 `PWIKI_VECTOR_IMAGE`、`PWIKI_VECTOR_MODEL_DIR`、`PWIKI_VECTOR_STATE_DIR` 和 owner-only 的 `PWIKI_VECTOR_CONFIG_FILE`。
- 策略中的 `sourcePath` 必须是 `/storage/<domain>/markdown`，`dataDir` 为 `/vector-state`，`modelDir` 为 `/vector-model`。登记和工作时使用同一份 `--vector-config` 字节及同一镜像版本。
- 结果保留在单独的 Pwiki 语义索引目录。共享 HTTPS 网关仍默认关键词，不必常驻加载模型。不要把未复核的 OCR 结果送进向量；只处理 M3 已生成并校对哈希的 Markdown。
