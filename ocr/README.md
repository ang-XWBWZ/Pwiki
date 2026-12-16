# M4：默认关闭的本地 OCR 与实测

先走 M3 原生解析。显式调用时，轻量 OCR 才处理标为 `needs_ocr` 的 PDF 页。工具不调用外部 API、没有云端回退、不会写原件、手工修订或索引。扫描图片可单独调用；DOCX/PPTX 的嵌入图像暂不支持。

## Docker 运行与复现

在仓库根目录构建。仅构建期下载 Debian 软件包，运行时断网：

```sh
docker build -t pwiki-dot-ocr:roadmap ocr
docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,noexec,size=256m \
  --cap-drop ALL --security-opt no-new-privileges --entrypoint python3 \
  pwiki-dot-ocr:roadmap /app/bench.py
```

镜像包含 Tesseract、英/简中本地语言模型、Poppler、Python 3。已有本机依赖时：

```sh
python3 ocr/bench.py --tessdata /path/to/local/tessdata --work-dir /tmp/pwiki-ocr-set \
  --output /tmp/pwiki-ocr-set/benchmark.json
PWIKI_TEST_TESSDATA=/path/to/local/tessdata python3 -m unittest discover -s ocr -p 'test_ocr.py'
```

若系统已有对应语言，可省略 `--tessdata`。也可在执行前另外准备官方 [tessdata_fast 4.1.0](https://github.com/tesseract-ocr/tessdata_fast/releases/tag/4.1.0) 的 `eng.traineddata`；本次 SHA-256 为 `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2`。英语和简中混排可显式用 `--lang eng+chi_sim`，但本次未验证中文准确率。

## 对需要识别的页执行

```sh
python3 ocr/run_ocr.py ingest --root /path/to/storage --domain demo \
  --manifest /path/to/storage/demo/manifests/test.current.json --lang eng
python3 ocr/run_ocr.py image --root /path/to/storage --domain demo --image page.png --lang eng
```

M3 联动核验原件哈希和域边界，只处理标记的 PDF 页。输出 JSON 保留原件、页号、哈希、识别文本、像素坐标框和逐词置信度。原件改动后拒绝沿用过时的清单。缓存按域、图像 SHA-256、引擎版本、语言模型哈希及选项隔离；重试未改页可命中缓存，跨域不复用。OCR 文本只保存在独立候选文件，不自动入库。复核通过后，操作者可将确认内容写入 M3 保留的手工修订，并保留原件页标再索引。

## 实测结果

[benchmark-local.json](benchmark-local.json) 来自 Ryzen AI 9 H 365、Tesseract 5.5.5、官方英文模型。五页由脚本生成。文字页预先设定归一化字符错误率 CER ≤8%。表格只核对数字词，公式只核对规范化字符串，不主张结构复原。

| 样本 | 原生文字 CER | Tesseract CER | 数字或公式 |
|---|---:|---:|---|
| 原生 | 0% | 0% | 原生解析已足够 |
| 扫描 | 100%（空） | 0% | 需对照原页 |
| 表格 | 100%（空） | 0% | 4/4 数字词；未验证行列关系 |
| 公式 | 100%（空） | 4.55% | 0/1 公式精确匹配 |
| 混合 | 79.27% | 0% | 原生仅找到标题 |

冷跑分别记录渲染与识别，合计约 454–545 ms/页；Tesseract 单子进程峰值约 108–111 MiB，5/5 原样重跑命中缓存。RSS 不含整个机器或 GPU。计时采用约 15 ms 的轮询粒度。4/5 页按历史示例 0.05 元/页演算为 0.20 元，实际远程调用和费用为零。没有测真实资料分流比例、人工修订时间或整机功耗，不外推生产吞吐。

另外在独立测试域用真实 M3 CLI 入库，OCR 识别扫描页后比对原页，将包含 PHOENIX 2026 的文字写入该域的人工修订，并附原 PDF 的 `#page=2`。用 Pwiki 的 `context -k --json` 验证命中这段文字和修订稿第 3–5 行。关键词引用指向审核稿，审核稿上的链接定位原件页；不是把模型候选直接当证据。

[Docker 实测](benchmark-docker.json) 使用断网容器和 Tesseract 5.3.0，5/5 缓存命中；文字 CER 分别为 2.63%、0%、0%、4.55%、0%。该版在原生层页比直接提取多两个字符错误，再次说明原生优先。

## 可选本地 PaddleOCR-VL 1.8 对照

参照 [Paddle 官方 GGUF 模型说明](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8-GGUF#run-the-gguf-pipeline)，事先在独立环境准备 PaddleOCR 3.8、PaddlePaddle、PP-DocLayoutV4 及配套 GGUF 权重和视觉投影；固定版本和 SHA-256。仅官方 BF16 两文件合计就约 1.8 GB。准备好后，把服务端和客户端放进同一个断网容器，只走回环；实际文档不进入联网环境。

```sh
# 终端 1：在同一隔离环境启动 CPU 识别服务。
llama-server --model /models/PaddleOCR-VL-1.8-GGUF.gguf \
  --mmproj /models/PaddleOCR-VL-1.8-GGUF-mmproj.gguf \
  --alias PaddleOCR-VL-1.8-0.9B --n-gpu-layers 0 --no-mmproj-offload \
  --host 127.0.0.1 --port 8118 --ctx-size 16384 --parallel 1
# 终端 2：执行整页而非仅验证模型加载。
paddleocr doc_parser --input /fixture/page-2.png --pipeline_version v1.8 --device cpu \
  --vl_rec_backend llama-cpp-server --vl_rec_server_url http://127.0.0.1:8118/v1 \
  --vl_rec_api_model_name PaddleOCR-VL-1.8-0.9B --use_layout_deform True --save_path /output
```

GPU 对照仅在设备可用时把 `--n-gpu-layers` 改为 99、去掉 `--no-mmproj-offload`；先保持版面 CPU、单并发和输入不变。记录冷启动、渲染、布局、区域识别、端到端时间及峰值 RAM/VRAM。将测量写入 `page-N.json`，如 `{"text":"...","elapsed_ms":123,"peak_rss_kib":456,"peak_vram_mib":0,"version":"..."}`，用 `ocr/bench.py --paddle-dir PATH` 导入同一评估函数。脚本会区分独立实测导入和本次脚本自行执行的后端。

### 等工作量成本

`cost_model.py` 用同一批未缓存页数比较本地与云端等价处理，不联网。缺少实测功耗、当前报价或人工纠错时间时，对应项保留空值，不填零冒充测量。以下是旧路线图里的 500 页里 30 页、0.05 元/页示例，不是当前市场报价或实际账单：

```sh
python3 ocr/cost_model.py --incoming 500 --eligible-rate 0.06 \
  --cache-hit-rate 0 --deep-rate 0 --light-seconds 0.5 --light-cloud 0.05
```

简中 Docker 对照见 [实测 JSON](benchmark-chinese-docker.json)，复现脚本为 `chinese_docker_probe.py`。该单页只检验合成简中/英文文字，不证明手写、公式、表格结构或任一真实资料集的精度。

### 已跑通的 PaddleOCR-VL 1.8 CPU 对照

在 AMD Ryzen AI 9 H 365 Linux 主机上使用官方 BF16 GGUF 与官方 PP-DocLayoutV4，Python 3.11 / PaddleOCR 3.8.0 / PaddlePaddle 3.2.1，llama.cpp `b13375`（`ad73927e6`），6 个识别线程，未启用 GPU。以下是同一套合成 S1，不是产品基准。

| 路线 | 观察 |
| --- | --- |
| 原生提取 | 有文本层的页正确；纯扫描页没有文字；混合页保留标题但漏掉扫描内容 |
| Tesseract | 普通文本核对通过；表格盲测 4/4 个数字；公式精确命中 0/1。保持为复核稿 |
| Paddle 识别器直读整页 | 19.39–19.92 秒/页。普通文字识别正确，但任务类型由测试给定，表格/公式返回结构化标记，不能按纯文本 CER 排名 |
| **完整 Paddle + PP-DocLayoutV4** | **7.47–22.33 秒/页，中位 8.04 秒**。五页归一化文字 CER 为 0、数字 4/4、公式精确项 1/1；布局器把合成表格判成文字行，仍未证明表格单元格结构 |
| 简中样页 | [轻量 OCR](benchmark-chinese-docker.json) 与 [完整 Paddle](benchmark-paddle-chinese.json) 分别记录实际结果；一个合成页不能外推到真实文档 |

完整链路的进程峰值 RSS 分别约 1.12 GiB（版面）和 2.35 GiB（识别），不是同一时刻峰值，也不含整机功耗。PaddleX 提醒 llama.cpp 后端不采纳 Paddle 的 `min_pixels`/`max_pixels`，本次由识别服务独立设置图像 token 上限。默认用原生提取；OCR 候选先用轻量识别，公式和结构复核等确实需要时再用完整 Paddle。没有真实云账单或手工校对工时。

[识别器直读](benchmark-paddle-direct.json) · [完整流水线](benchmark-paddle-full.json) · [模型版本、SHA-256、耗时与进程内存](benchmark-paddle-cpu-metadata.json)。

使用工作目录中已下载并校验的 [官方 GGUF](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8-GGUF) 与 [PP-DocLayoutV4](https://huggingface.co/PaddlePaddle/PP-DocLayoutV4)。先用 `bench.py --work-dir ./synthetic-pages` 生成合成页，再执行：

```sh
python3 ocr/paddle_cpu_probe.py --server /path/llama-server \
  --model /path/PaddleOCR-VL-1.8-GGUF.gguf \
  --projector /path/PaddleOCR-VL-1.8-GGUF-mmproj.gguf \
  --images ./synthetic-pages --layout-dir /path/PP-DocLayoutV4 \
  --out ./paddle-page-results --threads 6

python3 ocr/bench.py --paddle-dir ./paddle-page-results --output ./comparison.json
```

探针不会下载权重。完整模式要求本地已安装 PaddleOCR 及 CPU PaddlePaddle；llama-server 只监听回环，并使用一次性密钥。若需要操作系统级零外网保证，将探针和服务放入同一断网容器/网络命名空间。导入的对照报告不触发云调用。
