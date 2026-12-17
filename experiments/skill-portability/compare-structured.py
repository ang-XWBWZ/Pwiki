#!/usr/bin/env python3
"""Compare raw three-arm decoder traces on identical prompts and settings."""
import argparse
from collections import Counter
import json
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("directories", nargs="+", type=Path)
args = p.parse_args()
cases = ("lookup", "resume", "append")
arms = ("short", "short-envelope", "short-typed")
rows = {}
for d in args.directories:
    for f in d.glob("*.json"):
        x = json.loads(f.read_text())
        key = x["model"], x["caseId"], x["condition"]
        if key in rows or key[1] not in cases or key[2] not in arms:
            p.error(f"duplicate or unexpected trial: {f}")
        rows[key] = x
if not rows:
    p.error("no trials")
for model in sorted({k[0] for k in rows}):
    print(model)
    for case in cases:
        original = rows.get((model,case,arms[0]))
        if original is None:
            p.error(f"baseline missing: {model} {case}")
        def comparable(x):
            return [x[k] for k in ("prompt","systemHash","schemaHash","skillHash","modelDigest",
                                   "ollamaVersion","seed","maxTurns")] + [
                {k:v for k,v in x["config"].items() if k!="format"}]
        for mode in arms[1:]:
            other = rows.get((model,case,mode))
            if not other or comparable(original)!=comparable(other):
                p.error(f"missing or mismatched comparison: {model} {case} {mode}")
    for mode in arms:
        group = [rows[model,case,mode] for case in cases]
        calls = [e for x in group for e in x["trace"]]
        print(f"  {mode:15} full {sum(x['score']['success'] for x in group)}/3"
              f" | accepted trials {sum(any(not e['isError'] for e in x['trace']) for x in group)}/3"
              f" | accepted calls {sum(not e['isError'] for e in calls)}/{len(calls)}"
              f" | stops {dict(Counter(x['stop'] for x in group))}")
        for x in group:
            print(f"    {x['caseId']:<6} {x['score']['stepsPassed']}/{x['score']['stepsTotal']}"
                  f" steps; stop={x['stop']} ; tools={','.join(e['name'] + ('!' if e['isError'] else '') for e in x['trace']) or '-'}")
