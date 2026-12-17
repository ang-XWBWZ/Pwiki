# 中文多格式拟真验收：虚构冷链交接

同样三页内容分别生成有文字层的 PDF 和无文字层扫描 PDF：项目交接正文、带重复数值的六行网格表、两条简单公式。另有 DOCX 巡检安排和 HTML 备忘。全部由代码生成，不读取个人资料；不是纸张实扫、真实业务抽样或生产精度估计。

## 复现

在仓库根目录，需 Python（安装 Pillow 和 ReportLab 到隔离环境）、Poppler、含简中字体的 Noto CJK，以及当前源码构建的网关和 Worker Docker 镜像。默认字体路径为 `/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc` 的集合索引 2；必要时提供 `--font`。

```sh
python3 experiments/realistic-chinese/run.py /tmp/pwiki-new-chinese   --worker-image pwiki-worker:local --mcp-image pwiki-mcp:local
```

可另加 `--paddle-root`，引用上一轮已准备的 CPU 实验目录，结构与
[`paddle_cpu_probe.py`](../../ocr/paddle_cpu_probe.py) 一致：本机 Paddle Python 虚拟环境
`py/`、`PP-DocLayoutV4-pinned`、两个 GGUF 文件和
`binary/llama-b13375/llama-server`。Paddle 使用当前环境中已有的显式本机权重和
回环推理服务；Tesseract 和真实 Pwiki stdio 客户端在断网容器执行。
Paddle 读制版 PNG，Tesseract 走实际 M4 从 PDF 重栅格化的路径；
它们是同页内容，但不是同字节图像，容器开销与 CPU 资源不用于计算相对速度。

## 评分与边界

- 正文／公式按 NFKC、去空白后的 Levenshtein 编辑数计分，保留字词错误；
  公式另外核对字面串，不将排版式等同于数学等价。
- 表格另外验 6 行，每行必须完整匹配批次、仓位、样本、超限、温差。
  仅能恢复数字不能算行匹配；整个网格也要求表头匹配。表格的文本 CER 会惩罚 HTML/LaTeX 标记，
  因此不作为结构验收结论。
- “人工纠错量”只记录归一化编辑数与待核行数，不虚报真实人工秒数；
  手工晋升用预编写的已复核测试稿模拟。OCR 原始稿没有自动成为索引证据。
- M3 有原生 PDF 正文页、表格页、公式页、DOCX 和 HTML；MCP 检查同一个内容哈希
  的行引用与源文件回读，并核对 1/2/3 页的源文件链接与定位记录。
