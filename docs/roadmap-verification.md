# Pwiki 路线图交付与复核

基线：已发布 1.4.0（`a4ba374`）。本地交付分支：`dot/roadmap-20261216`。原 `main` 的未提交工作不被覆盖；新成果不等于 npm 或 GitHub 已发布版本。验收环境是 Linux、AMD Ryzen AI 9 H 365、Docker Engine 29.10.2；不是之前讨论的 Win11 / RTX 5070，也没有使用 GPU。

| 里程碑 | 已验收 | 诚实边界 |
| --- | --- | --- |
| M0/M1 | 保留 stdio；关闭原客户端后恢复任务；隔离同名文件与任务；重试只存一次；旧引用复核；并发写旧版本只成功一次；源索引原子发布 | 协同进程走同一工作区锁；外部编辑器不参与锁，不保证多网关写入 |
| M2 | HTTPS Compose、真实 Keycloak 26.8.3 的授权码 + S256 PKCE、TLS 内省、受众/读写/项目隔离、实时撤权；重建容器续读；用原路径与空索引恢复 | Keycloak 烟测使用静态受众映射；实际手机设备跨网、真实资料和选定生产地址未验，未公开端口 |
| M3 | 文本、HTML、现代 Office、PDF 原生提取；保留源、页码、稿件与人工修订；域内缓存；混合 PDF 的稀疏标题不能遮住扫描正文 | 扫描候选是可复核的启发式；传统二进制 Office、密码 PDF、任意复杂跨页表格不宣称支持 |
| M4 | 同一批五页比较原生提取、断网 Docker Tesseract、完整 PaddleOCR-VL 1.8 CPU；测误差、耗时、独立进程 RSS、缓存、数字/公式精确项；另测简中 | 精确公式与表格结构不是普通文字 CER；暂不自动审批、入库、外发或付费调用；不以合成样本估算实际每千页人工纠错时间 |
| M5 | 授权断网 worker，原件先存、离线可排队、挂掉后重领，重试去重、可复用产物；独立 OCR 和本地 ONNX 向量策略；网关不重启即可索引新 Markdown | 首版信任域是同一 Docker 主机、本地 SQLite；不把网络共享卷、多主机或 GPU 调度记作已验 |

## 复核结果与命令

完整本机回归包含 89 项 Core、25 项 MCP/交接、8 项入库、8 项 OCR/成本以及 10 项队列测试。额外通过 3 组真实 Docker 冒烟：联动入库/OCR/HTTPS、Keycloak、无网络 BGE 向量。

在仓库根目录可以审查以下变更，并复跑：

```sh
git log --oneline a4ba374..HEAD
git diff --check a4ba374..HEAD
git diff --stat a4ba374..HEAD
npm run verify:roadmap
```

在本机从**当前待验收提交**构建网关、worker 和向量镜像。旧镜像没有新合约及文档版本行为，不能用于新版的发布门槛。示例：

```sh
docker build -f deploy/Dockerfile -t pwiki-mcp:review .
docker build -f worker/Dockerfile -t pwiki-worker:review .
docker build -f worker/Dockerfile.vector -t pwiki-worker:review-vector \
  --build-arg GATEWAY_IMAGE=pwiki-mcp:review --build-arg WORKER_IMAGE=pwiki-worker:review .
PWIKI_REQUIRE_RELEASE_SMOKES=1 \
PWIKI_IMAGE=pwiki-mcp:review \
PWIKI_WORKER_E2E_IMAGE=pwiki-worker:review \
PWIKI_VERIFY_KEYCLOAK=1 \
PWIKI_TEST_MODELS_DIR=/absolute/models \
PWIKI_TEST_TESSDATA=/absolute/tessdata \
PWIKI_VECTOR_IMAGE=pwiki-worker:review-vector \
PWIKI_VECTOR_MODEL_DIR=/absolute/models/bge-base-zh-v1.5 \
npm run verify:roadmap
```

- 按 [Docker 运行手册](../ops/README.md) 从源码构建。实际 Docker 试验使用独立命名的 Compose 项目、临时目录、临时 CA/身份和回环端口；退出清理自己的测试容器。不停止其他 Docker 工作负载。
- 专项证据：[HTTPS 与备份恢复](../mcp/remote/test/server.test.mjs)、[真实 Keycloak](../ops/keycloak-smoke/README.md)、[入库与复核](../ingest/INGEST.md)、[OCR 报告](../ocr/README.md)、[worker 租约和向量](../worker/README.md)。
- 英文合成样本以字符错误率、精确数字/公式 token 和原页定位核对。Docker 轻量 OCR 对表格 4 个数字全命中，公式精确 token 未命中（0/1），未证明表格结构或数学等价。五页暖缓存命中 5/5。简中/英文合成扫描页中，轻量 OCR 去空白后 65 个字符、0 个编辑；这是单页，不是线上精度。
- 完整 PaddleOCR-VL 1.8 CPU 流水线在同批五页的归一化 CER 为 0，表格数字 4/4、公式精确词 1/1；表格被布局模型识别为文字行，不等于验证了单元格结构。7.47–22.33 秒/页，中位数 8.04 秒。参见 [完整结果](../ocr/benchmark-paddle-full.json) 与 [模型/进程证据](../ocr/benchmark-paddle-cpu-metadata.json)。
- 模型、原件、私钥、令牌和生成的本机目录均不提交。任何有意外发资料或产生云费的步骤都未配置默认启用。

## 生产验收

用真实桌面和手机的正式 OAuth 客户端、两个网络、私网地址和非敏感项目，复跑登录、只读、撤权、跨项目隔离、续写和备份恢复。记录客户端版号、协商协议版本、快照 ID、网关到 IdP 的地址关系；不要记录令牌。该步骤不需要开放互联网入口，不能用两个回环客户端替代。
