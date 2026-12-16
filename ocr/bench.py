#!/usr/bin/env python3
"""Synthetic, licensed-by-us offline page benchmark; no downloads during execution."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import platform
import re
import shutil
import tempfile
import time
import unicodedata
import zlib

from run_ocr import OcrError, command, engine_signature, raster, recognize

WIDTH, HEIGHT = 612, 792
# Predeclared gate: prose ≤8% CER. Tables/formulas always require checking
# topology/equivalence against the original, even when exact tokens match.
CASES = [
    ("text-layer", "Pwiki keyword evidence\nThe audit sample stays local.\nInvoice reference 3075.", "native"),
    ("scan", "Pwiki scanned evidence\nArchive batch PHOENIX 2026.\nRead original page before deciding.", "scan"),
    ("table", "Sample inventory\nItem Qty Total\nOrchid 8 12.50\nCedar 15 27.10", "scan"),
    ("formula", "A symbolic example\nE = m * c^2\nDo not infer structure from glyphs.", "scan"),
    ("mixed", "Mixed page header\nRaster fragment LANTERN 47.\nThe source image remains reviewable.", "mixed"),
]


def stream(extra: bytes, data: bytes) -> bytes:
    return b"<< " + extra + b" /Length " + str(len(data)).encode() + b" >>\nstream\n" + data + b"\nendstream"


def pdf(pages: list[tuple[str, tuple[int, int, bytes] | None]], out: Path) -> None:
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"", b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>"]
    kids = []
    for text, image in pages:
        kid = len(objects) + 1
        kids.append(f"{kid} 0 R")
        resources = b"/Font << /F1 3 0 R >>"
        draw = b""
        if image:
            w, h, gray = image
            resources += f" /XObject << /Im0 {kid + 2} 0 R >>".encode()
            draw += f"q {WIDTH} 0 0 {HEIGHT} 0 0 cm /Im0 Do Q\n".encode()
        for line, y in zip(text.splitlines(), (708, 650, 602, 554), strict=False):
            value = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            draw += f"BT /F1 23 Tf 52 {y} Td ({value}) Tj ET\n".encode("ascii")
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {WIDTH} {HEIGHT}] /Contents {kid + 1} 0 R /Resources << ".encode()
            + resources + b" >> >>")
        objects.append(stream(b"", draw))
        if image:
            objects.append(stream(
                f"/Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode".encode(),
                zlib.compress(gray),
            ))
    objects[1] = ("<< /Type /Pages /Count " + str(len(kids)) + " /Kids [" + " ".join(kids) + "] >>").encode()
    output = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(output))
        output.extend(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(output)
    output.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    output.extend(b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:]))
    output.extend(f"trailer\n<< /Root 1 0 R /Size {len(offsets)} >>\nstartxref\n{xref}\n%%EOF\n".encode())
    out.write_bytes(output)


def fixture(directory: Path) -> Path:
    pages = []
    for n, (_, full, kind) in enumerate(CASES, 1):
        if kind == "native":
            pages.append((full, None))
            continue
        vector = directory / f"_fixture-vector-{n}.pdf"
        prefix = directory / f"_fixture-scan-{n}"
        native, scan = ("", full) if kind != "mixed" else (full.splitlines()[0], "\n" + "\n".join(full.splitlines()[1:]))
        pdf([(scan, None)], vector)
        command(["pdftoppm", "-singlefile", "-gray", "-r", "190", str(vector), str(prefix)])
        data = prefix.with_suffix(".pgm").read_bytes()
        magic, sizes, maximum, gray = data.split(b"\n", 3)
        w, h = map(int, sizes.split())
        if magic != b"P5" or maximum != b"255" or len(gray) != w * h:
            raise OcrError("Unrecognized Poppler synthetic fixture raster")
        pages.append((native, (w, h, gray)))
        vector.unlink()
        prefix.with_suffix(".pgm").unlink()
    out = directory / "synthetic-ocr.pdf"
    pdf(pages, out)
    return out


def norm(string: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", string).split())


def distance(left, right) -> int:
    previous = list(range(len(right) + 1))
    for i, a in enumerate(left, 1):
        row = [i]
        for j, b in enumerate(right, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (a != b)))
        previous = row
    return previous[-1]


def metrics(gold: str, heard: str, kind: str) -> dict:
    ref, got = norm(gold), norm(heard)[:8192]
    edits = distance(ref, got)
    word_edits = distance(ref.split(), got.split())
    labels = {"table": ["8", "12.50", "15", "27.10"], "formula": ["E=m*c^2"]}.get(kind)
    details = None
    if labels:
        observed = re.sub(r"\s", "", got) if kind == "formula" else None
        tokens = set(re.findall(r"(?<![\d.])\d+(?:\.\d+)?(?!\d)", got))
        hits = sum(label in tokens for label in labels) if observed is None else sum(label in observed for label in labels)
        details = {"tokens_expected": len(labels), "tokens_found": hits, "layout_or_equivalence_verified": False}
    return {"characters_expected": len(ref), "character_edits": edits, "cer": round(edits / max(1, len(ref)), 4),
            "words_expected": len(ref.split()), "word_edits": word_edits,
            "word_error_rate": round(word_edits / max(1, len(ref.split())), 4),
            "blank": not got, "requires_structure_review": details is not None, "structure": details,
            "prose_gate_pass": (edits / max(1, len(ref)) <= 0.08) if not details else None}


def benchmark(work: Path, *, lang: str, tessdata: Path | None, paddle_dir: Path | None = None) -> dict:
    work.mkdir(parents=True, exist_ok=True)
    pdf_file = fixture(work)
    signature = engine_signature(lang, tessdata)
    rows = []
    for page, (kind, expected, layer) in enumerate(CASES, 1):
        started = time.perf_counter()
        raw, rss = command(["pdftotext", "-f", str(page), "-l", str(page), "-layout", str(pdf_file), "-"])
        native = {"elapsed_ms": round((time.perf_counter() - started) * 1000, 2), "peak_rss_kib": rss,
                  **metrics(expected, raw.decode("utf-8", "replace"), kind)}
        image, render = raster(pdf_file, page, work / f"page-{page}")
        first = recognize(image, root=work / "cache", domain="synthetic", lang=lang, tessdata=tessdata, signature=signature)
        second = recognize(image, root=work / "cache", domain="synthetic", lang=lang, tessdata=tessdata, signature=signature)
        light = {**metrics(expected, first["text"], kind),
                 **{k: first[k] for k in ("elapsed_ms", "peak_rss_kib", "cache_hit")},
                 "warm_cache_hit": second["cache_hit"], "warm_cache_elapsed_ms": second["elapsed_ms"],
                 "reference": {"page": page, "box_words": len(first["words"]), "dimensions_px": first["dimensions_px"]}}
        row = {"page": page, "kind": kind, "layer": layer, "native": native, "raster": render, "tesseract": light}
        if paddle_dir is not None:
            path = paddle_dir / f"page-{page}.json"
            if path.is_file() and path.stat().st_size <= 2 * 1024 * 1024:
                payload = json.loads(path.read_text(encoding="utf-8"))
                row["paddle_user_run"] = {**metrics(expected, payload["text"], kind),
                    **{k: payload.get(k) for k in ("elapsed_ms", "peak_rss_kib", "peak_vram_mib", "version", "mode")}}
        rows.append(row)
    eligible = sum(row["layer"] != "native" for row in rows)
    imported = sum("paddle_user_run" in row for row in rows)
    return {"fixture": "Pwiki S1 synthetic, not representative of production", "runtime": platform.platform(),
            "tesseract": signature[0], "pages": rows, "paddle_executed": False, "paddle_executed_here": False,
            "paddle_imported_pages": imported,
            "warm_cache_hit_rate": sum(row["tesseract"]["warm_cache_hit"] for row in rows) / len(rows),
            "simulated_deep_stage": {"manual_fixture_selection_pages": eligible,
                "price_per_page_cny_example": 0.05, "hypothetical_total_cny": round(eligible * 0.05, 2),
                "network_requests": 0, "actual_cloud_charge": 0},
            "unverified": (["Paddle CPU performance"] if not imported else []) + [
                "Paddle GPU performance", "real documents and Chinese or handwriting in this fixture",
                "semantic table/formula fidelity", "human correction time", "host power and GPU memory"]}


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--lang", default="eng")
    p.add_argument("--tessdata", type=Path)
    p.add_argument("--work-dir", type=Path, help="Optional, retain generated PDF/PNG and benchmark-only cache")
    p.add_argument("--paddle-dir", type=Path, help="Optional directory of locally produced page-n.json results")
    p.add_argument("--output", type=Path)
    a = p.parse_args()
    with tempfile.TemporaryDirectory(prefix="pwiki-ocr-bench-") as tmp:
        result = benchmark(a.work_dir or Path(tmp), lang=a.lang, tessdata=a.tessdata, paddle_dir=a.paddle_dir)
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if a.output:
        a.output.write_text(output, encoding="utf-8")
    else:
        print(output, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
