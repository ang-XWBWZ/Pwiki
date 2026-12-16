#!/usr/bin/env python3
"""Reproducible PaddleOCR-VL 1.8 CPU probe, using pre-fetched artifacts only."""
from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
from pathlib import Path
import socket
import subprocess
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener

ALIAS = "PaddleOCR-VL-1.8-0.9B"
TASKS = {1: "OCR:", 2: "OCR:", 3: "Table Recognition:", 4: "Formula Recognition:", 5: "OCR:"}
HTTP = build_opener(ProxyHandler({}))


def port_number():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def rss_peak(pid):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmHWM:"):
                return int(line.split()[1])
    except OSError:
        pass
    return None


def request(url, payload=None, timeout=120, key=None):
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    if key:
        headers["Authorization"] = "Bearer " + key
    body = json.dumps(payload).encode() if payload is not None else None
    with HTTP.open(Request(url, data=body, headers=headers), timeout=timeout) as response:
        data = response.read(4 * 1024 * 1024 + 1)
    if len(data) > 4 * 1024 * 1024:
        raise RuntimeError("Local model response exceeds 4 MiB")
    return json.loads(data)


def direct(endpoint, image, number, key):
    if image.stat().st_size > 16 * 1024 * 1024:
        raise ValueError("Page PNG exceeds 16 MiB")
    b64 = base64.b64encode(image.read_bytes()).decode("ascii")
    result = request(endpoint + "/v1/chat/completions", {
        "model": ALIAS, "max_tokens": 600, "temperature": 0, "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64}},
            {"type": "text", "text": TASKS[number]},
        ]}],
    }, key=key)
    choice = result["choices"][0]
    return choice["message"]["content"], {"finish_reason": choice.get("finish_reason"), "usage": result.get("usage")}


def official(endpoint, layout_dir, key):
    # With the recognizer and layout weights explicitly set, the CLI does not
    # download them. For guaranteed isolation run client and server in the same
    # network-disabled container/namespace.
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    from paddleocr import PaddleOCRVL
    pipeline = PaddleOCRVL(
        pipeline_version="v1.8", device="cpu", layout_detection_model_dir=str(layout_dir),
        use_doc_orientation_classify=False, use_doc_unwarping=False,
        vl_rec_backend="llama-cpp-server", vl_rec_server_url=endpoint + "/v1", vl_rec_api_key=key,
        vl_rec_api_model_name=ALIAS, use_layout_deform=True,
    )
    def run(image, _number):
        blocks = []
        for item in pipeline.predict(str(image)):
            value = item.json
            value = value.get("res", value)
            blocks.extend(value.get("parsing_res_list") or [])
        if not blocks:
            return "", {"blocks": []}
        return "\n".join(str(b.get("block_content") or "") for b in blocks), {
            "blocks": [b.get("block_label") for b in blocks],
        }
    return run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--projector", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True, help="Directory containing synthetic page-1.png ... page-5.png")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=6)
    parser.add_argument("--page", type=int, action="append", choices=list(TASKS))
    parser.add_argument("--layout-dir", type=Path, help="Pre-fetched PP-DocLayoutV4, enables full official PaddleOCR layout + GGUF")
    parser.add_argument("--image-max-tokens", type=int, default=2048)
    args = parser.parse_args()
    if not 1 <= args.threads <= 32 or not 128 <= args.image_max_tokens <= 8192:
        parser.error("threads must be 1–32, image max tokens 128–8192")
    for argument in (args.server, args.model, args.projector):
        if not argument.is_file():
            parser.error(f"Pre-fetched file not found: {argument.name}")
    if args.layout_dir and not (args.layout_dir.is_dir() and (args.layout_dir / "inference.pdiparams").is_file()):
        parser.error("Pre-fetched PP-DocLayoutV4 inference weights are required for full layout")
    args.out.mkdir(parents=True, exist_ok=True)
    port = port_number()
    endpoint = f"http://127.0.0.1:{port}"
    version = subprocess.run([str(args.server.resolve()), "--version"], capture_output=True, text=True, check=True)
    version_text = next((line for line in (version.stdout + version.stderr).splitlines() if line.startswith("version:")), "llama.cpp")
    mode = "full PaddleOCR 1.8 layout + GGUF CPU" if args.layout_dir else "GGUF CPU element recognizer; oracle task kind; no layout analysis"
    server_args = [
        str(args.server.resolve()), "-m", str(args.model.resolve()), "--mmproj", str(args.projector.resolve()),
        "--alias", ALIAS, "--host", "127.0.0.1", "--port", str(port), "-c", "12288", "--parallel", "1",
        "-ngl", "0", "--no-mmproj-offload", "-t", str(args.threads), "-tb", str(args.threads),
        "--image-max-tokens", str(args.image_max_tokens), "--cors-origins", "localhost", "--no-cors-credentials",
    ]
    key = secrets.token_urlsafe(32)
    child_env = {name: os.environ[name] for name in ("PATH", "HOME", "LD_LIBRARY_PATH", "LANG") if name in os.environ}
    child_env["LLAMA_API_KEY"] = key
    with (args.out / "server.log").open("w") as log:
        started = time.perf_counter()
        process = subprocess.Popen(server_args, stdout=log, stderr=subprocess.STDOUT, env=child_env)
        try:
            for _ in range(240):
                if process.poll() is not None:
                    raise RuntimeError("Local engine failed to start; see server.log")
                try:
                    request(endpoint + "/health", timeout=2, key=key)
                    break
                except (URLError, TimeoutError):
                    time.sleep(0.5)
            else:
                raise RuntimeError("Local engine did not become ready")
            startup_ms = round((time.perf_counter() - started) * 1000, 2)
            runner = official(endpoint, args.layout_dir, key) if args.layout_dir else lambda p, n: direct(endpoint, p, n, key)
            pages = []
            for number in args.page or list(TASKS):
                where = args.images / f"page-{number}.png"
                start = time.perf_counter()
                text, detail = runner(where, number)
                elapsed = round((time.perf_counter() - start) * 1000, 2)
                record = {"page": number, "text": text, "elapsed_ms": elapsed, "peak_rss_kib": rss_peak(process.pid),
                          "peak_vram_mib": None, "version": version_text, "mode": mode, **detail}
                (args.out / f"page-{number}.json").write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
                pages.append({k: v for k, v in record.items() if k != "text"})
                print(f"page {number}: {elapsed} ms; {len(text)} chars", flush=True)
            summary = {"mode": mode, "engine": version_text, "threads": args.threads,
                       "startup_ms": startup_ms, "image_max_tokens": args.image_max_tokens,
                       "paddle_layout_process_peak_rss_kib": rss_peak(os.getpid()) if args.layout_dir else None, "pages": pages}
            (args.out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
