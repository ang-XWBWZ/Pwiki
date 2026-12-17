#!/usr/bin/env python3
"""Summarize paired outcome and the complete 2x2 discovery × skill design."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median

def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directories", type=Path, nargs="+")
    args = cli.parse_args()
    arms = ("bare", "off", "skill-bare", "skill")
    cells = defaultdict(list)
    paired = defaultdict(dict)
    for directory in args.directories:
        for path in sorted(directory.glob("*.json")):
            row = json.loads(path.read_text(encoding="utf-8"))
            model = row.get("modelName", row.get("model"))
            if isinstance(model, dict):
                model = model["name"]
            case = row.get("caseId", row.get("case"))
            arm = row.get("condition", row.get("arm"))
            if not isinstance(model, str) or case not in ("lookup", "resume", "append") or arm not in arms:
                cli.error(f"unexpected trial identity: {path}")
            ident = (model, case, row["seed"])
            if arm in paired[ident]:
                cli.error(f"duplicate trial: {ident} {arm}")
            paired[ident][arm] = row
            cells[model, arm].append(row)
    if not paired or not all(set(group) == set(arms) for group in paired.values()):
        cli.error("expected complete four-condition paired groups")
    for model in dict.fromkeys(model for model, _ in cells):
        print(f"\n{model}")
        for arm in arms:
            group = cells[model, arm]
            stop = Counter(str(item["stop"]) for item in group)
            errors = sum(entry.get("isError", False) is True for item in group for entry in item["trace"])
            called = sum(bool(item["trace"]) for item in group)
            passed = sum(item["score"]["success"] for item in group)
            facts = sum(item["score"]["finalCorrect"] for item in group)
            substeps = sum(item["score"]["stepsPassed"] for item in group)
            max_steps = sum(item["score"]["stepsTotal"] for item in group)
            first_tokens = [item["turns"][0].get("prompt_eval_count") for item in group if item["turns"]]
            first_tokens = [x for x in first_tokens if isinstance(x, int)]
            print(f"  {arm:11} full={passed}/{len(group)} final={facts}/{len(group)} "
                  f"steps={substeps}/{max_steps} called={called}/{len(group)} tool_errors={errors} "
                  f"median_first_prompt_tokens={median(first_tokens) if first_tokens else 'NA'} stop={dict(stop)}")
            print(" " * 14 + " ".join(
                f'{i.get("caseId", i.get("case"))}={int(i["score"]["success"])}'
                for i in sorted(group, key=lambda x: x.get("caseId", x.get("case")))))
            for item in group:
                if not item["score"]["success"]:
                    missed = [k for k, ok in item["score"]["milestones"].items() if not ok]
                    missing_answer = [k for k, ok in item["score"].get("finalChecks", {}).items() if not ok]
                    print(f'                {item.get("caseId", item.get("case"))}: '
                          f'missing={missed}, final={missing_answer}, stop={item["stop"]}')
        for name, treatment, control in (
            ("Skill with full descriptions", "skill", "off"),
            ("Skill with bare descriptions", "skill-bare", "bare"),
            ("Descriptions without Skill", "off", "bare"),
            ("Descriptions with Skill", "skill", "skill-bare"),
        ):
            transitions = Counter((group[control]["score"]["success"], group[treatment]["score"]["success"])
                                  for (m, _, _), group in paired.items() if m == model)
            print(f"  {name}: rescued={transitions[False, True]} lost={transitions[True, False]}")

if __name__ == "__main__":
    main()
