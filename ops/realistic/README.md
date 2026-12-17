# Pwiki 拟真验收总入口

这套环境以本地集成分支为准。所有文件、账号、临时证书和任务均为测试专用，
不挂个人知识库、不对外监听、不部署、不发布，也不把容器节点当成真实硬件。
不同实验的输出放在一个新目录中；复现不会覆盖上一轮报告或仓库里的证据。

使用 Linux、非 root 的 Docker/Compose 用户、Node 24（或仓库支持的 Node 22+）、
Python 3、Poppler、Tesseract、OpenSSL、Noto Sans CJK 字体和本地 Ollama。
先安装 Node 依赖并从当前提交构建 [三种镜像](../../docs/roadmap-verification.md#复核结果与命令)；
本地须已有 Keycloak 26.8.3 镜像、BGE、Tesseract 英文测试语言和
Qwen2.5 3B 权重。中文资料实验另需 Pillow、ReportLab 和预装的
PaddleOCR-VL 1.8 CPU 实验运行时（见 [OCR 文档](../../ocr/README.md)）。

```sh
export PWIKI_IMAGE=pwiki-mcp:review
export PWIKI_WORKER_E2E_IMAGE=pwiki-worker:review
export PWIKI_VECTOR_IMAGE=pwiki-worker:review-vector
export PWIKI_TEST_MODELS_DIR=/absolute/local-models
export PWIKI_VECTOR_MODEL_DIR=/absolute/local-models/bge-base-zh-v1.5
export PWIKI_TEST_TESSDATA=/absolute/tessdata
export PWIKI_CHINESE_PYTHONPATH=/absolute/python-packages
# Optional if those wheels were installed for a different Python:
export PWIKI_CHINESE_PYTHON=/absolute/compatible/python
export PWIKI_PADDLE_ROOT=/absolute/paddle-cpu-lab
bash ops/realistic/run.sh /absolute/new-results-directory
```

按阶段复现：标准回归，三网段交接，旧库迁移，分离计算节点，中文入库与
OCR，经验生命周期，M6 二轮对照。任一必需阶段执行失败，脚本停止并保留
已经产生的日志。模型/识别质量的负结果会记录在报告里，不被解释成通过产品门槛。
