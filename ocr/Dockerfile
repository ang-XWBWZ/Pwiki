FROM debian:bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim poppler-utils \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY run_ocr.py bench.py /app/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 65532:65532
ENTRYPOINT ["python3", "/app/run_ocr.py"]
