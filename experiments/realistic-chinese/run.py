"""Run a synthetic Chinese M3/M4 acceptance with explicit review boundaries."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time
import unicodedata

from generate import build, PROSE, ROWS, FORMULA, TABLE_TITLE

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EXPECT = ["\n".join(PROSE), "\n".join([TABLE_TITLE]+[" ".join(row) for row in ROWS]), "\n".join(FORMULA)]
TERMS = [["CW-261217-A", "青槐回传", "备用传感器未启用"], ["AC41", "AC46", "0.52"], ["(2.05+2.50+0.25)/3", "(8/120)*100%"]]

def run(args, *, capture=True, env=None):
    result = subprocess.run(args, text=True, capture_output=capture, timeout=300, env=env)
    if result.returncode:
        raise RuntimeError(f"{shlex.join(args)}: {result.stderr or result.stdout or result.returncode}")
    return result.stdout

def normalized(s):
    return "".join(unicodedata.normalize("NFKC", s).split())

def edits(a,b):
    row = list(range(len(b)+1))
    for i,x in enumerate(a,1):
        next_ = [i]
        for j,y in enumerate(b,1):
            next_.append(min(row[j]+1, next_[-1]+1, row[j-1]+(x != y)))
        row = next_
    return row[-1]

def rows(text):
    if re.search(r"<(?:td|tr)[ >]", text, re.I):
        return [[normalized(re.sub(r"<[^>]+>", "", cell)) for cell in re.findall(r"<td[^>]*>(.*?)</td>", row, re.I | re.S)]
                for row in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.I | re.S)]
    found = []
    for line in text.splitlines():
        if line.strip().startswith("|"):
            found.append([normalized(c) for c in line.strip().strip("|").split("|")])
        else:
            flat = normalized(line)
            m = re.match(r"^(AC4[1-6])([南北东][一二])(\d{3})(\d)(\d\.\d{2})$", flat)
            if m:
                found.append(list(m.groups()))
    return found

def score(text, page):
    expected, actual = normalized(EXPECT[page-1]), normalized(text)
    count = edits(expected, actual)
    terms = TERMS[page-1]
    out = {"character_edits": count, "reference_characters":len(expected), "cer":round(count/len(expected),4),
           "literal_terms": {x: x in actual for x in terms}}
    if page == 2:
        grid = rows(text)
        out["exact_data_rows"] = sum(list(r) in grid for r in ROWS[1:])
        out["expected_data_rows"] = len(ROWS)-1
        out["full_grid_exact"] = grid == [list(r) for r in ROWS]
    return out

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("out", type=Path)
    ap.add_argument("--font", type=Path, default=Path("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"))
    ap.add_argument("--worker-image", default="pwiki-worker:dot-review-20261217")
    ap.add_argument("--mcp-image", default="pwiki-mcp:dot-review-20261217")
    ap.add_argument("--paddle-root", type=Path)
    args = ap.parse_args()
    out = args.out.resolve()
    out.mkdir(mode=0o700)
    build(out,args.font,2)
    archive = out/"archive"
    samples = [("native","native.pdf"), ("scan","scan.pdf"), ("html","memo.html"), ("office","schedule.docx")]
    manifests = {d:json.loads(run([sys.executable,str(REPO/"ingest/ingest.py"),"--root",str(archive),
                "--domain","chinese","--document-id",d,"--input",str(out/file)])) for d,file in samples}
    assert [u["status"] for u in manifests["scan"]["units"]] == ["needs_ocr"]*3
    assert [u["status"] for u in manifests["native"]["units"]] == ["ok"]*3
    base = ["docker","run","--rm","--network","none","--read-only","--cap-drop","ALL",
            "--security-opt","no-new-privileges","--user",f"{os.getuid()}:{os.getgid()}",
            "--mount",f"type=bind,source={out},target=/fixture,readonly","--tmpfs","/tmp:rw,noexec,nosuid,size=192m"]
    report = {"m3_status":{d:[(u["locator"],u["status"]) for u in m["units"]] for d,m in manifests.items()},
              "engines":{}, "review_effort":"Normalized character-edit lower bound; no human time measured."}
    now=time.perf_counter()
    ocr_base = base + ["--mount", f"type=bind,source={archive},target=/archive"]
    ocr = json.loads(run(ocr_base + ["--entrypoint", "python3", args.worker_image, "/app/ocr/run_ocr.py",
                                     "ingest", "--root", "/archive", "--domain", "chinese", "--manifest",
                                     "/archive/chinese/manifests/scan.current.json", "--lang", "chi_sim+eng"]))
    assert not ocr["indexed"] and not ocr["manual_revision_changed"]
    assert [r["page"] for r in ocr["pages"]] == [1,2,3]
    tess=[]
    for row in ocr["pages"]:
        assert row["manual_review_required"] and row["source_sha256"] == manifests["scan"]["sha256"]
        artifact = archive / Path(row["artifact_path"]).relative_to("/archive")
        text = json.loads(artifact.read_text())["text"]
        page = row["page"]
        tess.append({"page":page,"raster":row["raster"],**score(text,page),"text":text})
    report["tesseract_total_wall_ms_including_container_start"]=round((time.perf_counter()-now)*1000)
    report["engines"]["tesseract"]=tess
    if args.paddle_root:
        root=args.paddle_root.resolve()
        run([str(root/"py/bin/python"),str(REPO/"ocr/paddle_cpu_probe.py"),"--server",str(root/"binary/llama-b13375/llama-server"),
             "--model",str(root/"PaddleOCR-VL-1.8-GGUF.gguf"),"--projector",str(root/"PaddleOCR-VL-1.8-GGUF-mmproj.gguf"),
             "--images",str(out),"--out",str(out/"paddle"),"--layout-dir",str(root/"PP-DocLayoutV4-pinned"),
             "--page","1","--page","2","--page","3"],capture=False,
            env={k:v for k,v in os.environ.items() if k != "PYTHONPATH"})
        paddle=[]
        for page in range(1,4):
            rec=json.loads((out/f"paddle/page-{page}.json").read_text())
            paddle.append({**rec,**score(rec["text"],page)})
        report["engines"]["paddle_full"]=paddle
    else:
        report["paddle_status"]="not requested; no claim of a Paddle run"
    # Simulated human approval: a pre-authored corrected record is explicitly
    # promoted here, not produced/approved automatically from OCR.
    original=manifests["scan"]["original"]
    (archive/"chinese/markdown/scan-reviewed.md").write_text(
        f"# 已审核修订模板\n\n[原件](../{original}#page=1)\n\n枫桥复核：{PROSE[3]}\n",encoding="utf-8")
    report["search"]=json.loads(run(base+["--mount",f"type=bind,source={HERE / 'search.mjs'},target=/opt/pwiki/chinese-search.mjs,readonly",
                               "--entrypoint","node",args.mcp_image,"/opt/pwiki/chinese-search.mjs"]))
    (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")

if __name__ == "__main__":
    main()
