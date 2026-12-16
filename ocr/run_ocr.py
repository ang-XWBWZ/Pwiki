#!/usr/bin/env python3
"""Offline, explicitly invoked OCR. No network clients, provider fallback or indexing side effects."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

SCHEMA = 2
MAX_SOURCE = 256 * 1024 * 1024
MAX_IMAGE = 32 * 1024 * 1024
MAX_OUTPUT = 8 * 1024 * 1024
DOMAIN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
LANG = re.compile(r"^[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+){0,3}$")


class OcrError(Exception):
    """User-actionable error safe to relay without printing document content."""


def sha256(path: Path, limit: int) -> str:
    h = hashlib.sha256()
    total = 0
    with path.open("rb") as f:
        for piece in iter(lambda: f.read(1024 * 1024), b""):
            total += len(piece)
            if total > limit:
                raise OcrError("Input exceeds local size limit")
            h.update(piece)
    return h.hexdigest()


def command(args: list[str], timeout: float = 60, output_limit: int = MAX_OUTPUT) -> tuple[bytes, int | None]:
    """Collect exact-child peak RSS (POSIX wait4), not cumulative subprocess RSS."""
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        env = {**os.environ, "LC_ALL": "C", "OMP_THREAD_LIMIT": "1"}
        if hasattr(os, "wait4"):
            with subprocess.Popen(args, stdout=out, stderr=err, env=env) as child:
                started = time.monotonic()
                timed_out = False
                while True:
                    pid, status, use = os.wait4(child.pid, os.WNOHANG)
                    if pid:
                        child.returncode = os.waitstatus_to_exitcode(status)
                        break
                    if time.monotonic() - started > timeout or out.tell() > output_limit:
                        child.kill()
                        _, status, use = os.wait4(child.pid, 0)
                        child.returncode = os.waitstatus_to_exitcode(status)
                        timed_out = True
                        break
                    time.sleep(0.015)
                if timed_out:
                    raise OcrError(f"{args[0]} exceeded its time or output limit")
                rss = int(use.ru_maxrss if sys.platform != "darwin" else use.ru_maxrss / 1024)
                code = child.returncode
        else:
            run = subprocess.run(args, stdout=out, stderr=err, env=env, timeout=timeout, check=False)
            rss, code = None, run.returncode
        if code != 0:
            # stderr can contain private paths or snippets; do not relay it.
            raise OcrError(f"{args[0]} failed (exit {code})")
        out.seek(0)
        result = out.read(output_limit + 1)
        if len(result) > output_limit:
            raise OcrError(f"{args[0]} exceeded its output limit")
        return result, rss


def cache_directory(root: Path, domain: str) -> Path:
    if not isinstance(domain, str) or not DOMAIN.fullmatch(domain):
        raise OcrError("Invalid OCR domain")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = root.resolve(strict=True)
    target = root
    for component in (domain, "ocr", "tesseract-v2"):
        target = target / component
        if target.is_symlink():
            raise OcrError("OCR cache cannot contain symlinks")
        target.mkdir(mode=0o700, exist_ok=True)
        if not target.is_dir():
            raise OcrError("OCR cache path is not a directory")
    return target


def parse_tsv(data: bytes) -> tuple[str, list[dict], list[int]]:
    rows = csv.DictReader(io.StringIO(data.decode("utf-8", "replace")), delimiter="\t", quoting=csv.QUOTE_NONE)
    required = {"level", "width", "height", "text", "page_num", "block_num", "par_num", "line_num", "conf", "left", "top"}
    if not required.issubset(set(rows.fieldnames or [])):
        raise OcrError("Tesseract did not return word-level TSV")
    lines: dict[tuple[str, ...], list[str]] = {}
    words = []
    size = [0, 0]
    for row in rows:
        if row.get("level") == "1" and not any(size):
            size = [int(row["width"]), int(row["height"])]
        word = (row.get("text") or "").strip()
        if row.get("level") != "5" or not word:
            continue
        key = tuple(row[k] for k in ("page_num", "block_num", "par_num", "line_num"))
        lines.setdefault(key, []).append(word)
        words.append({"text": word, "confidence": float(row["conf"]),
                      "box": [int(row[k]) for k in ("left", "top", "width", "height")]})
    return "\n".join(" ".join(line) for line in lines.values()), words, size


def engine_signature(lang: str, tessdata: Path | None) -> tuple[dict, list[str]]:
    if not isinstance(lang, str) or not LANG.fullmatch(lang):
        raise OcrError("Invalid Tesseract language list")
    setup = ["--tessdata-dir", str(tessdata.resolve(strict=True))] if tessdata else []
    available, _ = command(["tesseract", "--list-langs", *setup], timeout=15)
    version, _ = command(["tesseract", "--version"], timeout=15)
    listed = available.decode("utf-8", "replace").splitlines()
    found = re.search(r'"([^"]+)"', listed[0]) if listed else None
    trained = tessdata if tessdata else Path(found.group(1)) if found else None
    if not trained or any(code not in listed[1:] for code in lang.split("+")):
        raise OcrError("Required local Tesseract language missing; install traineddata first")
    hashes = {code: sha256(trained / (code + ".traineddata"), 80 * 1024 * 1024) for code in lang.split("+")}
    return {"version": version.decode("utf-8", "replace").splitlines()[0], "lang": lang, "models": hashes}, setup


def atomic_json(path: Path, payload: dict) -> None:
    fd, temp = tempfile.mkstemp(prefix=".ocr-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def recognize(image: Path, *, root: Path, domain: str, lang: str = "eng", psm: int = 6,
              tessdata: Path | None = None, signature: tuple[dict, list[str]] | None = None) -> dict:
    if psm not in (3, 4, 6, 7, 11, 12, 13):
        raise OcrError("Unsupported page segmentation option")
    if not image.is_file():
        raise OcrError("The local image is missing")
    engine, setup = signature or engine_signature(lang, tessdata)
    key_fields = {"schema": SCHEMA, "input_sha256": sha256(image, MAX_IMAGE), "engine": engine, "psm": psm}
    key = hashlib.sha256(json.dumps(key_fields, sort_keys=True).encode()).hexdigest()
    cache = cache_directory(root, domain) / (key + ".json")
    if cache.is_symlink():
        raise OcrError("OCR cache entry cannot be a symlink")
    started = time.perf_counter()
    if cache.exists():
        if not cache.is_file() or cache.stat().st_size > 4 * MAX_OUTPUT:
            raise OcrError("Invalid OCR cache entry")
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if saved.get("identity") != key_fields:
            raise OcrError("OCR cache validation failed")
        return {**saved, "cache_hit": True, "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
                "peak_rss_kib": None, "artifact_path": str(cache)}
    raw, rss = command(["tesseract", str(image.resolve()), "stdout", *setup, "-l", lang, "--psm", str(psm),
                        "-c", "tessedit_create_tsv=1", "-c", "tessedit_create_txt=0"])
    if key_fields["input_sha256"] != sha256(image, MAX_IMAGE):
        raise OcrError("Image changed during OCR; retry with a stable copy")
    text, words, dimensions = parse_tsv(raw)
    saved = {"identity": key_fields, "text": text, "words": words, "dimensions_px": dimensions,
             "state": "review" if text else "empty", "coordinate_space": "pixels-top-left"}
    atomic_json(cache, saved)
    return {**saved, "cache_hit": False, "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
            "peak_rss_kib": rss, "artifact_path": str(cache)}


def raster(pdf: Path, page: int, prefix: Path, *, dpi: int = 200) -> tuple[Path, dict]:
    if not 1 <= page <= 1000 or not 72 <= dpi <= 300:
        raise OcrError("PDF page or DPI is outside supported range")
    started = time.perf_counter()
    _, rss = command(["pdftoppm", "-f", str(page), "-l", str(page), "-singlefile",
                      "-r", str(dpi), "-scale-to", "3200", "-gray", "-png",
                      str(pdf.resolve()), str(prefix)], timeout=60)
    image = prefix.with_suffix(".png")
    if not image.is_file():
        raise OcrError("PDF page could not be rendered")
    return image, {"elapsed_ms": round((time.perf_counter() - started) * 1000, 2), "peak_rss_kib": rss}


def within(path: Path, parent: Path) -> Path:
    real = path.resolve(strict=True)
    if real != parent and parent in real.parents and path.is_file():
        return real
    raise OcrError("File is outside the selected storage domain")


def from_ingest(root: Path, domain: str, manifest: Path, *, lang: str, psm: int, tessdata: Path | None) -> dict:
    """Run only M3 needs_ocr PDF pages and retain page-to-original provenance."""
    if not DOMAIN.fullmatch(domain):
        raise OcrError("Invalid OCR domain")
    domain_dir = (root.resolve(strict=True) / domain)
    if domain_dir.is_symlink() or not domain_dir.is_dir():
        raise OcrError("Unknown or invalid OCR domain")
    manifest = within(manifest, domain_dir)
    if manifest.stat().st_size > MAX_OUTPUT:
        raise OcrError("Ingest manifest exceeds local size limit")
    data = json.loads(manifest.read_text(encoding="utf-8"))
    if data.get("domain") != domain or not isinstance(data.get("units"), list):
        raise OcrError("Ingest manifest does not match the selected domain")
    original_field = data.get("original") or data.get("original_path")
    if not isinstance(original_field, str):
        raise OcrError("Ingest manifest has no original path")
    original_path = Path(original_field)
    original = within(original_path if original_path.is_absolute() else domain_dir / original_path, domain_dir)
    if data.get("sha256") != sha256(original, MAX_SOURCE):
        raise OcrError("Original changed since ingest; re-ingest and review first")
    if original.suffix.lower() != ".pdf":
        raise OcrError("Flagged page OCR currently accepts PDF originals")
    wanted = [u["number"] for u in data["units"] if u.get("status") == "needs_ocr" and u.get("kind") == "page"]
    if any(type(page) is not int or not 1 <= page <= 1000 for page in wanted) or len(wanted) > 100:
        raise OcrError("Too many or invalid flagged PDF page numbers")
    pages = sorted(set(wanted))
    rows = []
    signature = engine_signature(lang, tessdata) if pages else None
    with tempfile.TemporaryDirectory(prefix="pwiki-page-") as tmp:
        for page in pages:
            image, render = raster(original, page, Path(tmp) / f"page-{page}")
            result = recognize(image, root=root, domain=domain, lang=lang, psm=psm, tessdata=tessdata, signature=signature)
            rows.append({"page": page, "original_path": str(original), "source_sha256": data["sha256"],
                         "manual_review_required": True, "raster": render, **result})
    if rows and data["sha256"] != sha256(original, MAX_SOURCE):
        raise OcrError("Original changed during OCR; rerun ingestion before review")
    return {"domain": domain, "document_id": data.get("document_id"), "pages": rows,
            "manual_revision_changed": False, "indexed": False}


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="method", required=True)
    for name, flag in (("image", "--image"), ("ingest", "--manifest")):
        mode = sub.add_parser(name)
        mode.add_argument(flag, type=Path, required=True)
        mode.add_argument("--root", type=Path, required=True)
        mode.add_argument("--domain", required=True)
        mode.add_argument("--lang", default="eng")
        mode.add_argument("--psm", type=int, default=6)
        mode.add_argument("--tessdata", type=Path)
    a = p.parse_args()
    kw = {"lang": a.lang, "psm": a.psm, "tessdata": a.tessdata}
    try:
        result = recognize(a.image, root=a.root, domain=a.domain, **kw) if a.method == "image" else (
            from_ingest(a.root, a.domain, a.manifest, **kw))
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except OcrError as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False), file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        print('{"error":"Invalid local OCR input or a required executable is unavailable"}', file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
