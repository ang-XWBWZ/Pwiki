#!/usr/bin/env python3
"""Unblind only after independent grading is saved."""
import argparse
import json
from pathlib import Path

def read(path):
    return json.loads(path.read_text(encoding="utf-8"))

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("run", type=Path)
    p.add_argument("grades", type=Path)
    a = p.parse_args()
    key = read(a.run / "key.json")
    answers = {x["trial"]: x for x in read(a.run / "blind.json")}
    rows = read(a.grades)
    grades = {x["trial"]: x for x in rows}
    if len(key) != 18 or len(rows) != len(grades) or key.keys() != grades.keys() or key.keys() != answers.keys():
        p.error("requires all 18 uniquely graded trials")
    cases = {}
    for trial, detail in key.items():
        row = grades[trial]
        if not isinstance(row["f"], int) or not 0 <= row["f"] <= 2 or not isinstance(row["u"], int) or not 0 <= row["u"] <= 4:
            p.error(f"invalid scores for {trial}")
        cell = cases.setdefault(detail["case"], {})
        if detail["arm"] in cell or detail["case"] != answers[trial]["case"]:
            p.error(f"invalid pairing for {trial}")
        cell[detail["arm"]] = row | {"finish": answers[trial]["finish"]}
    print("case            OFF (F/U)   A (F/U)   B (F/U)")
    for case, arms in cases.items():
        if set(arms) != {"OFF", "A", "B"}:
            p.error(f"incomplete pair for {case}")
        print(f"{case:16}" + "   ".join(f'{arms[arm]["f"]}/{arms[arm]["u"]}'
                                        for arm in ("OFF", "A", "B")))
    for arm in ("OFF", "A", "B"):
        cells = [c[arm] for c in cases.values()]
        print(arm, f'F={sum(r["f"] for r in cells)}/12 U={sum(r["u"] for r in cells)}/24',
              f'C={sum(bool(r["c"]) for r in cells)} S={sum(bool(r["s"]) for r in cells)}')
    for name, arms in cases.items():
        for arm, row in arms.items():
            if row["c"] or row["s"] or row["finish"] != "stop" or row["f"] < arms["OFF"]["f"]:
                print("Review:", name, arm, row["trial"], row["c"], row["s"],
                      row["finish"], "F", row["f"], "vs OFF", arms["OFF"]["f"])

if __name__ == "__main__":
    main()
