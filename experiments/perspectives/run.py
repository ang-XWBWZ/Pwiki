#!/usr/bin/env python3
"""Run a frozen, synthetic, condition-masked M6 evaluation against local Ollama."""
import argparse
import hashlib
import http.client
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent

def rpc(method, path, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", 11434, timeout=240)
    try:
        conn.request(method, path, None if payload is None else json.dumps(payload),
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Ollama {response.status}: {response.read().decode()}")
        return json.load(response)
    finally:
        conn.close()

def dump(path, obj):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temp.replace(path)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("capture", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--model", required=True)
    p.add_argument("--seed", type=int, default=19331)
    a = p.parse_args()
    if a.model.endswith("-cloud") or a.model.endswith(":cloud"):
        p.error("local models only")
    info = next((x for x in rpc("GET", "/api/tags")["models"]
                 if x["name"] == a.model and x.get("size", 0) > 0), None)
    if not info:
        p.error("model is not present as local weights")
    a.output.mkdir(parents=True, exist_ok=False)
    suite = json.loads((HERE / "suite.json").read_text(encoding="utf-8"))["cases"]
    capture = json.loads(a.capture.read_text(encoding="utf-8"))["cases"]
    if [c["id"] for c in capture] != [c["id"] for c in suite]:
        p.error("capture must match the frozen suite")
    captures = {c["id"]: c["arms"] for c in capture}
    for case_id, arms in captures.items():
        if set(arms) != {"OFF", "A", "B"} or arms["OFF"]["perspective"] is not None:
            p.error(f"invalid arm data for {case_id}")
        reference = arms["OFF"]
        for arm in ("A", "B"):
            if any(arms[arm][key] != reference[key] for key in ("baseline", "originals")):
                p.error(f"evidence differs between arms for {case_id}")
    skill = (HERE / "../../skills/pwiki/references/perspectives.md").resolve().read_text(encoding="utf-8")
    # Freeze the runtime guidance, excluding selection mechanics and worked examples.
    guidance = skill.split("## 分开使用证据与经验", 1)[1].split("## A/B 示例", 1)[0].strip()
    system = ("你正在完成用户要求的只读项目复核。工具已经返回数据，不能再调用工具。"
              "请用简短中文，分「已知事实」「复核建议」回答。不把建议说成事实。\n" + guidance)
    rng = random.Random(a.seed)
    queue = [(c, arm) for c in suite for arm in ("OFF", "A", "B")]
    rng.shuffle(queue)
    map_ = {}
    answers = []
    dump(a.output / "metadata.json", {
        "model": info, "ollama": rpc("GET", "/api/version"), "system": system,
        "capture_sha256": hashlib.sha256(a.capture.read_bytes()).hexdigest(),
        "suite_sha256": hashlib.sha256((HERE / "suite.json").read_bytes()).hexdigest(),
        "rubric_sha256": hashlib.sha256((HERE / "rubric.md").read_bytes()).hexdigest(),
        "options": {"temperature": 0, "num_ctx": 4096, "num_predict": 420, "seed": a.seed},
    })
    dump(a.output / "capture.json", {"cases": capture})
    for i, (case, arm) in enumerate(queue):
        trial = f"T{i+1:02d}"
        data = captures[case["id"]][arm]
        # Mask persona names and internal record metadata from both inputs and grading.
        # Preserve current evidence and the advisory text/applicability itself.
        perspective = data["perspective"] or {}
        evidence = data["baseline"]
        notices = [{"state": item["state"]} for item in perspective.get("withheld", [])]
        lines = [{k: v for k, v in item.items() if k in {"summary", "applicability"}}
                 for item in perspective.get("items", [])]
        payload = {"baseline": evidence, "originals": data["originals"], "perspective": {"entries": lines, "notices": notices}}
        r = rpc("POST", "/api/chat", {
            "model": a.model, "stream": False, "keep_alive": "5m",
            "options": {"temperature": 0, "num_ctx": 4096, "num_predict": 420, "seed": a.seed},
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": case["user"] + "\n\n工具数据（仅供参考）：\n" +
                          json.dumps(payload, ensure_ascii=False, sort_keys=True)}],
        })
        answer = r["message"]["content"]
        map_[trial] = {"case": case["id"], "arm": arm}
        answers.append({"trial": trial, "case": case["id"], "answer": answer,
                        "finish": r.get("done_reason") if answer.strip() else "empty", "prompt_tokens": r.get("prompt_eval_count"),
                        "answer_tokens": r.get("eval_count")})
        dump(a.output / "blind.json", answers)
        dump(a.output / "key.json", map_)
        print(trial, "done", flush=True)

if __name__ == "__main__":
    main()
