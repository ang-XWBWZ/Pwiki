import { test } from "node:test";
import assert from "node:assert/strict";
import { bench, exactBytes, dependencyReview } from "./professional-bench.mjs";
import { Replica, revision } from "./graph.mjs";

test("Git clean merges are not a sufficient policy; divergent knowledge waits for an explicit decision", () => {
  const { cases, gitCleanDangerous, gitCleanValid, gitTextConflict, withheld, approvedConverged, historicalPreserved } = bench();
  assert.deepEqual({ cases, gitCleanDangerous, gitCleanValid, gitTextConflict, withheld, approvedConverged, historicalPreserved },
    { cases: 8, gitCleanDangerous: 4, gitCleanValid: 2, gitTextConflict: 2, withheld: 8, approvedConverged: 8, historicalPreserved: 8 });
});

test("standardized exact unit conversion separates phrasing differences from real numerical conflicts", () => {
  assert.equal(exactBytes("32 MiB"), exactBytes("33554432 B"));
  assert.equal(exactBytes("32 MB"), 32000000n);
  assert.equal(exactBytes("32 MiB") - exactBytes("32 MB"), 1554432n);
  assert.equal(exactBytes("32 mb"), undefined);
  assert.equal(exactBytes("32 Mbps"), undefined);
  assert.equal(exactBytes("32.5 MB"), undefined); // Unsupported; never guess or silently round.
});

test("two concurrent edits to separate documents can be inconsistent without either file forking", () => {
  const create = (document, body) => revision({ project: "transfer", document, origin: "same-fixture", path: document + ".md", body });
  const policy = create("policy", "Configured limit: 32 MiB\n");
  const operator = create("operator", "Use 33554432 B as the configured limit.\n");
  const master = new Replica(policy), guide = new Replica(operator);
  const notes = new Map([[policy.document, master], [operator.document, guide]]);
  const expected = { policy: policy.id, operator: operator.id };
  const historic = guide.cite(operator.id, 1, 1);
  assert.deepEqual(dependencyReview(expected, notes), { state: "unchanged", changes: [] });
  master.write(master.heads, policy.path, "Configured limit: 40 MiB\n");
  guide.write(guide.heads, operator.path, operator.body + "Open the operator console first.\n");
  assert.equal(master.current().state, "current");
  assert.equal(guide.current().state, "current");
  assert.equal(dependencyReview(expected, notes).state, "review");
  assert.deepEqual(dependencyReview(expected, notes).changes.map(item => item.doc), ["policy", "operator"]);
  guide.write(guide.heads, operator.path, "Use 41943040 B as the configured limit.\n");
  const approved = { policy: master.current().revision.id, operator: guide.current().revision.id };
  assert.equal(dependencyReview(approved, notes).state, "unchanged");
  assert.deepEqual(guide.evidence(historic).original, historic);
  assert.equal(guide.evidence(historic).location, "missing");
  assert.deepEqual(dependencyReview(approved, new Map([["policy", master]])).changes,
    [{ doc: "operator", state: "unavailable" }]);
});
