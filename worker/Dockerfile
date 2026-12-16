FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pwiki \
    && useradd --no-create-home --uid 10001 --gid 10001 pwiki
WORKDIR /app
COPY ingest/ingest.py /app/ingest/ingest.py
COPY ocr/run_ocr.py /app/ocr/run_ocr.py
COPY worker/pwiki_worker.py /app/worker/pwiki_worker.py
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["python3", "/app/worker/pwiki_worker.py"]
