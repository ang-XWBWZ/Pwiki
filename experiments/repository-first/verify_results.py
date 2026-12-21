#!/usr/bin/env python3
"""Offline verification of archived synthetic routing prompts and exact-letter scores."""
import ast
import hashlib
import json
import pathlib
import random
from collections import Counter

root = pathlib.Path(__file__).parent


def verify(script, result_file):
    source = (root / script).read_text(encoding="utf8")
    # Read the archived fixture definitions, not the runner's network or file-write code.
    tree = ast.parse(source)
    declarations = {}
    for statement in tree.body:
        if isinstance(statement, ast.FunctionDef):
            break
        if isinstance(statement, ast.Assign):
            name = statement.targets[0].id
            if name in ("OLD", "NEW", "OLD_ZH", "NEW_EN"):
                declarations[name] = ast.literal_eval(statement.value)
            elif name == "models":
                declarations[name] = ast.literal_eval(statement.value)
            elif name == "cases":
                declarations[name] = [
                    {keyword.arg: ast.literal_eval(keyword.value) for keyword in call.keywords}
                    for call in statement.value.elts
                ]
            elif name == "conditions":
                declarations[name] = [
                    (ast.literal_eval(node.elts[0]), declarations[node.elts[1].id], ast.literal_eval(node.elts[2]))
                    for node in statement.value.elts
                ]

    result = json.loads((root / result_file).read_text(encoding="utf8"))
    records = result["results"]
    cases = {case["id"]: case for case in declarations["cases"]}
    conditions = {name: (guide, structured) for name, guide, structured in declarations["conditions"]}
    assert set(result["models"]) == set(declarations["models"])
    assert result["conditions"] == list(conditions)
    expected_tasks = {(model, condition, case) for model in result["models"] for condition in conditions for case in cases}
    assert len(records) == len(expected_tasks)
    assert {(row["model"], row["condition"], row["case"]) for row in records} == expected_tasks
    scores = Counter()
    for row in records:
        case = cases[row["case"]]
        guide, structured = conditions[row["condition"]]
        options = list(enumerate(case["choices"]))
        random.Random(sum(map(ord, case["id"]))).shuffle(options)
        labels = "ABCD"
        answer = labels[[key for key, _ in options].index(0)]
        facts = json.dumps(case["facts"], ensure_ascii=False) if structured else "；".join(
            f"{key} 是 {json.dumps(value, ensure_ascii=False)}" for key, value in case["facts"].items()
        ) + "。"
        prompt = (
            f"{guide}\n\n实际用户：{case['user']}\n工作区反馈：{facts}\n选一个下一步，只输出大写选项字母 A/B/C/D，不解释。\n"
            + "\n".join(f"{labels[i]}. {choice}" for i, (_, choice) in enumerate(options))
        )
        assert row["prompt_sha256"] == hashlib.sha256(prompt.encode()).hexdigest(), row
        assert row["expected"] == answer, row
        assert row["ok"] == (row["raw"] == answer), row
        scores[(row["model"], row["condition"])] += int(row["ok"])
    print(f"{result_file}: {len(records)} prompt hashes and scores verified")
    for (model, condition), score in sorted(scores.items()):
        print(f"  {model} {condition}: {score}/{len(cases)}")


if __name__ == "__main__":
    verify("routing_pilot.py", "routing-pilot-results.json")
    verify("routing_language_check.py", "routing-language-results.json")
