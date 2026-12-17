import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { Replica, revision } from "./graph.mjs";
import { knowledge } from "./professional-cases.mjs";

export function threeWay(base, left, right) {
  const work = mkdtempSync(join(tmpdir(), "pwiki-semantic-merge-"));
  try {
    for (const [name, body] of [["base", base], ["left", left], ["right", right]]) writeFileSync(join(work, name), body);
    const result = spawnSync("git", ["merge-file", "--diff3", "-p", "left", "base", "right"],
      { cwd: work, encoding: "utf8", timeout: 5000 });
    if (result.error || result.status === null || result.status < 0 || result.status > 127) {
      throw new Error("git merge-file failed: " + (result.error?.message ?? result.stderr));
    }
    return { status: result.status === 0 ? "clean" : "text-conflict", text: result.stdout };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function exactBytes(input) {
  const parts = /^(\d{1,16}) (B|MB|MiB)$/.exec(input);
  if (!parts) return;
  return BigInt(parts[1]) * { B: 1n, MB: 1000000n, MiB: 1048576n }[parts[2]];
}

/** A declared evidence dependency gate, not semantic inference or confirmation. */
export function dependencyReview(declared, available) {
  const changes = Object.entries(declared).flatMap(([doc, expected]) => {
    const state = available.get(doc)?.observation();
    if (!state || state.state !== "current") return [{ doc, state: state?.state ?? "unavailable" }];
    return expected === state.revision.id ? [] : [{ doc, state: "changed" }];
  });
  return { state: changes.length ? "review" : "unchanged", changes };
}

export function bench() {
  const items = knowledge.map(item => {
    assert(item.valid(item.answer), item.id + ": invalid reviewer fixture");
    const g = revision({ project: "technical-manuals", document: item.id, origin: "fixture",
      path: item.id + ".md", body: item.base });
    const left = new Replica(g), right = new Replica(g);
    const ref = left.cite(g.id, 4, 4);
    const a = left.write(left.heads, g.path, item.a);
    const b = right.write(right.heads, g.path, item.b);
    const git = threeWay(item.base, item.a, item.b);
    const actual = git.status === "text-conflict" ? git.status : item.valid(git.text) ? "clean-valid" : "clean-dangerous";
    assert.equal(actual, item.structural, item.id + ": expected baseline changed");
    assert.equal(left.receive(b), "admitted");
    assert.equal(right.receive(a), "admitted");
    assert.equal(left.current().state, "conflict");
    assert.equal(right.current().state, "conflict");
    assert.deepEqual(left.heads, right.heads);
    assert.deepEqual(left.evidence(ref).original, ref);
    // Applying the fixture judge's choice models an explicit approval; no model determines the answer.
    const merged = left.write(left.heads, g.path, item.answer);
    assert.equal(right.receive(merged), "admitted");
    assert.equal(right.current().state, "current");
    assert.equal(right.current().revision.body, item.answer);
    assert.deepEqual(right.evidence(ref).original, ref);
    return { id: item.id, source: item.source, git: actual, withheld: true, explicitApprovalConverged: true,
      historicalCitationPreserved: true, why: item.reason };
  });
  const tally = name => items.filter(item => item.git === name).length;
  return { cases: items.length, gitCleanDangerous: tally("clean-dangerous"), gitCleanValid: tally("clean-valid"),
    gitTextConflict: tally("text-conflict"), withheld: items.filter(i => i.withheld).length,
    approvedConverged: items.filter(i => i.explicitApprovalConverged).length,
    historicalPreserved: items.filter(i => i.historicalCitationPreserved).length, items };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(bench(), null, 2));
}
