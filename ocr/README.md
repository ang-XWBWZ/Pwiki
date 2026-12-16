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
