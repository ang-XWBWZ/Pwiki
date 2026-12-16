# M3 · 本地文档入库

在 Linux / Docker 中使用 Python 3.10+。PDF 需要 `poppler-utils` 提供的 `pdftotext`、`pdfinfo`、`pdfimages`，其余格式只用 Python 标准库。没有网络调用、模型下载、GPU 或云 API。命令接收已获准读取的**本地**文件路径；不要把此 CLI 作为任意路径的远程上传接口。

```sh
python3 ingest/ingest.py \
  --root /var/lib/pwiki-ingest --domain notes \
  --input /srv/pwiki-import/outline.pdf --document-id outline

python3 -m unittest discover -s ingest -p test_ingest.py
```

支持 TXT、Markdown、HTML、带文字层的 PDF、DOCX、PPTX、XLSX。HTML 不下载图片或链接、不运行脚本。Office 读取 OOXML 的正文或工作表，不执行宏、公式、外链；表格公式仅保留原式和已有缓存值。DOCX 不猜测物理分页；PPTX/XLSX 分别按幻灯片/工作表定位。PDF 保留 1-based 原始页码和可打开原件的 `#page=N` 链接。空页、低字符数、疑似乱码、三行以上疑似多栏/表格会触发复核。有意留白的页面也可能进入候选。为避免漏掉只有原生页眉、正文是大扫描图的页面，如果单张栅格图的估算绘制面积达到页面的 45%，且原生文本不超过 4 行、240 个字母或数字字符，还会标记为 `mixed_image_text`。小标志不会触发；满页装饰图可能误报，多块小图拼成的正文、裁剪/旋转造成的绘制面积误差、原生长标题可能漏报。规则只能筛候选，不能证明页面质量；不会自动外发或执行文档内请求。

## 目录和更新

```text
STORAGE/<domain>/
  originals/<sha256>.<ext>                保留原件，不覆盖
  drafts/<cache-key>.md                   分版本机器稿
  manifests/<cache-key>.json              分版本解析器信息与完整性哈希
  manifests/<document-id>.current.json    当前文档的原件、定位和状态
  markdown/<document-id>.md               给 Pwiki 的当前机器稿
  manual/<document-id>.md                 人工维护位置，解析器不创建或覆盖
```

载入 **`STORAGE/<domain>/markdown`**，不要把整个存储树给 MCP 或 Pwiki 索引。新的机器结果不会把人工稿混入搜索，也不会覆盖它；审核后，管理员可把人工稿作为单独可审计的知识源载入。重建索引、变更 embedding 不会重新解析原件。相同授权域中内容哈希、格式、解析器实现版本、PDF 阈值及 Poppler 版本相等，就使用缓存；不同域不共享物理缓存。相同 PDF 的任意一页变更会生成整个新版本，旧页不会与新页拼接，跨页表格合并和人工稿重基仍需审核。首次只保存机读档；低质量候选由后续本地 OCR 消费。

CLI 退出状态为 0 时 stdout 一行 JSON，其中 `index_dir`、`original_path`、`markdown_path`、`manifest_path`、`draft_path`、`manual_path` 是本地绝对路径，仅给受信任调用者。清单中的 `original`、`markdown`、`manual` 相对授权域目录。清单 `units` 中每项有 `number`、`kind`、`status`（`ok` 或 `needs_ocr`）、`reasons`、`locator` 和 `original`。默认 ID 基于文件名，在同域同名会视作同一文档；同名原件请显式给不同的 `--document-id`。容器入口或队列必须在调用前验证身份、域和输入位置；路径隔离不等于多租户授权。

此版本不解析旧版 `.doc/.xls/.ppt`、受密码保护的 PDF、HTML 图片、复杂 Office 渲染样式。安装依赖不由 CLI 自动完成。单文件与展开大小有限制；运维应再用非 root、只读输入挂载、禁网和容器层的资源限制处理不可信文档。
