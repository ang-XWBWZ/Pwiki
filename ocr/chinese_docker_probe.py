#!/usr/bin/env python3
"""Generate a synthetic Chinese page and benchmark local Docker Tesseract."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time

from bench import distance, norm

LINES = [
    "Pwiki 本地知识库验收",
    "任务进度：已经验证关键词检索。",
    "下一步：复测扫描件导入，核对原件第 7 页。",
    "表格金额 12.50 元，公式单独复核。",
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--font", required=True, type=Path)
    parser.add_argument("--image", required=True, help="Already built Pwiki worker image")
    parser.add_argument("--out", required=True, type=Path, help="Result and generated scan directory")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    png = out / "chinese-page.png"
    subprocess.run(["magick", "-size", "1280x680", "xc:white", "-font", str(args.font.resolve()),
                    "-fill", "#111111", "-pointsize", "45", "-interline-spacing", "36",
                    "-annotate", "+68+119", "\n".join(LINES), str(png)], check=True, timeout=30)
    command = ["docker", "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges:true", "--user", f"{os.getuid()}:{os.getgid()}",
               "--mount", f"type=bind,source={png},target=/page.png,readonly",
               "--entrypoint", "tesseract", args.image, "/page.png", "stdout",
               "-l", "chi_sim+eng", "--psm", "6"]
    start = time.perf_counter()
    run = subprocess.run(command, check=True, capture_output=True, text=True, timeout=40)
    elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
    expected, recognized = norm("\n".join(LINES)), norm(run.stdout)
    flatten = lambda text: "".join(text.split())
    edits = distance(flatten(expected), flatten(recognized))
    result = {"case": "one synthetic Simplified Chinese/English scan",
              "engine": "Docker Tesseract chi_sim+eng",
              "expected": expected, "recognized": recognized,
              "non_whitespace_characters": len(flatten(expected)), "edits_without_whitespace": edits,
              "cer_without_whitespace": round(edits / len(flatten(expected)), 4),
              "wall_ms_including_container_start": elapsed_ms,
              "requires_review": True, "cloud_requests": 0}
    (out / "report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
