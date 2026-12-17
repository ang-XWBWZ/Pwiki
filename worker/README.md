# M5：离线独立计算节点

这是本地、同一信任域的第一版任务队列。资料先进入私有、有哈希的原件存储，再登记 SQLite 任务。计算节点停机不会阻塞登记和已有 Markdown 的关键词检索；任务完成时复用 M3 的同一份产物，生成供索引的 Markdown。该进程没有端口，不收远程任意路径，不执行作业指定的命令，也不调用云服务。默认执行原生 CPU 解析；需要 OCR 的页面由 M3 标记，不会自动外发或启用 GPU。可选模式只用本机 Tesseract，生成需人工复核的独立稿，不改写索引或手工修订。

## 本机

使用 Python 3.11+。准备分开的、本地磁盘上的 `queue`、`archive`、`inbox` 和凭据目录。队列与归档不能互相嵌套；队列只允许属主访问。将准许处理的文件放在自选的 `inbox`。

```sh
umask 077
mkdir -p /path/private/{queue,archive,inbox,secrets}
python3 worker/pwiki_worker.py --queue-root /path/private/queue register \
  --domain personal --worker cpu-a --credential-file /path/private/secrets/cpu-a
python3 worker/pwiki_worker.py --queue-root /path/private/queue enqueue \
  --domain personal --inbox /path/private/inbox --input example.pdf
python3 worker/pwiki_worker.py --queue-root /path/private/queue work-once \
  --domain personal --worker cpu-a --credential-file /path/private/secrets/cpu-a \
  --storage /path/private/archive
python3 worker/pwiki_worker.py --queue-root /path/private/queue show --domain personal --job 'JOB_ID'
```

`work-once` 无可领取任务时返回 `idle`，长期服务用 `serve`。索引该域的 `archive/personal/markdown`，不要索引原件、队列、凭据或其他域目录。CLI 都由可信本地管理员运行。凭据文件不打印、不覆盖；`revoke --domain personal --worker cpu-a` 后，注册另一个 ID 即可轮换，等待中的其他授权节点可重领。撤权后旧租约不能完成提交；先前已授权的本地解析进程在下一次续租时停止。

若明确启用 OCR，在相同镜像的入队和执行命令后都附加 `--ocr-lang eng`（或 `chi_sim+eng`）。语言和 OCR 脚本版本纳入队列键；原生节点和另一种语言的节点不会领取。只处理 PDF 中 M3 标记的页面，结果返回复核稿的位置而非整份 OCR 文本。每阶段用独立子进程，退出时释放计算资源，没有常驻推理或隐式回退。

## Docker

```sh
docker build -f worker/Dockerfile -t pwiki-worker:local .
sh worker/smoke-docker.sh pwiki-worker:local
# 可选：宿主需有 pdftoppm，用合成 PDF 验证容器 OCR
PWIKI_SMOKE_OCR=1 sh worker/smoke-docker.sh pwiki-worker:local
```

容器默认非 root；匹配宿主私有目录的 UID/GID。生产运行参照 smoke 脚本中的 worker 调用：队列卷、M3 归档卷和只读凭据卷，`--network none`、不发布端口。管理员入队用单独的一次性容器，只读挂载放行的 inbox；计算进程不挂载 inbox。使用相同容器镜像完成入队和执行；保存下述目录时不要把 SQLite 的 WAL 文件分开复制。

## 可选：本地向量计算

默认入队不会启用 embedding。预先离线准备本地 ONNX 模型和只读向量配置，然后在入队和 worker 命令上都附加 `--vector-config /etc/pwiki-vector/vector.json`。向量配置需包含与归档一致的 `domain` 和绝对 `sourcePath`（例如 `/storage/personal/markdown`），其余字段参见向量入口。两端使用相同脚本和配置字节；配置改动会生成不同工单，原生节点不会误领。

从同一 checkout 已构建的网关以及基础 worker 镜像构建向量镜像：

```sh
docker build -f worker/Dockerfile.vector -t pwiki-worker:vector \
  --build-arg GATEWAY_IMAGE=pwiki-mcp:local --build-arg WORKER_IMAGE=pwiki-worker:local .
```

向量节点仍须用 `--network none`，只读挂载模型与配置，仅写入为该项目分配的向量状态目录，禁止多个独立服务同时写同一状态目录。节点用原生入库产生的 Markdown 的确切 SHA-256 验证输入，固定执行受控 Node 入口；OCR 复核稿不会作为向量语料。队列结果只记是否入索引、文档 ID 和计数，不保留模型路径或向量。按一个主机上的受信本地实例设计，不连接第三方 embedding 或模型下载服务。

## 验收与限制

- `python3 -m unittest discover -s worker -p test_worker.py`：任务重启后的存续；无节点时原件可读；租约争抢只一方成功；到期、撤权和重领后旧节点不能完成；失败退避与重试上限；重复提交及两个读取方复用产物；真实 M3 CLI 写出索引 Markdown。
- 入队键包含域、内容 SHA-256、扩展名和 M3 脚本版本。同字节、同格式可复用；不同版本的 worker 不会默默执行旧任务。升级前排空旧版本或明确重入队；旧状态可以查询。失败不打开云回退。
- 队列是本地 SQLite WAL。多进程可以在同一本地卷争抢租约，但不要放到 NFS，也不能把共享数据库访问当作不可信节点之间的权限隔离。Docker 建议每个信任域单独配置卷和运行账号。未实现跨主机领取、GPU 调度、常驻模型闲置卸载或多副本共享数据库。
- 任务可能在解析完成但任务提交之前中断，重领时可再执行一次。固定每份原件的 M3 文档 ID，M3 的内容缓存和独立手工修订保证不重复生成逻辑原件，不承诺子进程只运行一次。建议停写后备份队列和归档；部署前演练恢复。存储中的无引用对象不自动删除。

已有匹配的量化本地 ONNX 模型时，可用同一个受限运行方式验证独立容器：

```sh
sh worker/smoke-vector-docker.sh pwiki-worker:vector /absolute/local-model DIMENSION
```

该脚本只处理临时合成文档，验证向量计数和维度，不挂载个人知识库。

### Updating an existing document

A domain's inbox-relative path identifies a logical document by default. Enqueue
the same relative path again after editing: changed content gets a new job, and
only the newest requested job can publish to the document's single indexed
`markdown/doc-….md` path. Exact repeat uploads at the head reuse the existing
job; distinct logical documents with the same bytes reuse the original and
extraction cache, not the visible document identity. Use a consistent
`--document-id doc-your-stable-id` on **every** upload when moving or renaming a
document, changing file extensions, or supplying a domain from separate inboxes
where the same relative path denotes different documents. IDs are scoped to
the domain and chosen by the local enqueue operator, not remote clients.

The last published Markdown stays visible until the newest job can publish;
a failed or pending replacement does not remove it. Superseded jobs can
finish preparing their immutable artifacts but do not alter search or vectors.
Check `result.publication` in `show`; `published` means the job published at that
time, not that its version is still current. `published_markdown_sha256`
identifies that publication. For history, use that job's original, draft and
revision manifest; the stable Markdown path always points at the current
publication. After refresh, an older checkpoint anchored to the stable path
detects the content change and asks for review. Existing manual/OCR proposal
files are not overwritten by native ingest. The Markdown replacement is atomic;
the companion current manifest is a separate replace, and a worker retry
reconciles the two if interrupted between them.

**Before upgrading a populated domain:** stop old workers and snapshot queue
and storage. Existing content-addressed `markdown/job-*.md` paths cannot be
mapped back to names reliably (older submissions staged names as `source.ext`).
The upgrade never deletes or guesses these files. Re-enqueue pending uploads
with the new worker policy. For a legacy document, identify its old paths from
known job receipts and compare their original hashes with the intended
document, then enqueue and verify the new stable publication. In a maintenance
window, only after verifying each mapping, move the confirmed legacy Markdown
paths outside the indexed directory to a private archive and refresh. Legacy
citations then report unavailable rather than silently resolving to the new
file; recreate the checkpoint against the stable path after reviewing the
new version. Do not bulk-delete or globally hide unknown legacy files.
