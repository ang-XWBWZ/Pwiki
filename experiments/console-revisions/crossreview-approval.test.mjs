// In-memory revision exercise only. "Incomplete" is about a known missing
// ancestor, not a promise that all replicas or undiscovered heads are synced.
import assert from "node:assert/strict";
import test from "node:test";
import { Replica, revision } from "./graph.mjs";

const genesis = () => revision({ project: "instrument-lab", document: "calibration-ledger", origin: "shared",
  path: "calibration/ledger.md", body: "# Calibration ledger\n\nInstrument M4\nTolerance: 2 mV" });
const edit = (parent, body, path = parent.path) => revision({ ...parent, parents: [parent.id], body, path });
const admit = (replica, ...versions) => {
  for (const v of versions) assert.equal(replica.receive(v), "admitted");
};

test("an exact match for two local heads cannot approve a conflict with a known ancestry gap", () => {
  const g = genesis(), lab = new Replica(g);
  const archived = lab.cite(g.id, 3, 3);
  const siteA = edit(g, "# Ledger\n\nInstrument M4\nTolerance: 3 mV");
  const siteB = edit(g, "# Ledger\n\nInstrument M4\nTolerance: 4 mV");
  const parent = edit(siteB, "# Incoming validation\n\nInstrument M4\nRecorded uncertainty: 0.1 mV");
  const child = edit(parent, "# Published validation\n\nInstrument M4\nTolerance: 5 mV", "archive/ledger.md");
  admit(lab, siteA, siteB);
  const observed = lab.heads;
  assert.deepEqual(observed, [siteA.id, siteB.id].sort());
  assert.equal(lab.receive(child), "missing_parents");
  assert.deepEqual(lab.heads, observed, "a pending version must not alter the local head set");
  assert.throws(() => lab.write(observed, g.path, "Premature conflict approval"), /HISTORY_INCOMPLETE/);
  assert.throws(() => lab.write(observed, g.path, null), /HISTORY_INCOMPLETE/, "tombstone approval follows the same policy");
  assert.deepEqual(lab.heads, observed, "neither rejected operation may publish");
  assert.deepEqual(lab.observation(), { state: "incomplete", heads: observed, pending: [child.id] });
  assert.deepEqual(lab.evidence(archived), { original: archived, location: "incomplete" });

  admit(lab, parent);
  assert.ok(["admitted", "duplicate"].includes(lab.receive(child)));
  assert.throws(() => lab.write(observed, g.path, "Old approval"), /HEAD_SET_CHANGED/);
  const updated = [siteA.id, child.id].sort();
  assert.deepEqual(lab.observation(), { state: "conflict", heads: updated });
  const approved = lab.write(updated, child.path, "# Reviewed ledger\n\nTolerance: 5 mV\nInstrument M4");
  assert.deepEqual(approved.parents, updated);
  assert.deepEqual(lab.observation(), { state: "current", revision: approved });
  const located = lab.evidence(archived);
  assert.equal(located.location, "candidate");
  assert.deepEqual(located.original, archived);
  assert.equal(located.candidate.path, child.path);
  assert.equal(located.candidate.first, 4);
});

test("one local head permits ordinary offline work without clearing a known ancestry gap", () => {
  const g = genesis(), lab = new Replica(g);
  const first = edit(g, "# Remote log\n\nInstrument M4");
  const later = edit(first, "# Remote log\n\nTolerance: 5 mV");
  assert.equal(lab.receive(later), "missing_parents");

  const draft = lab.write([g.id], g.path, "# Local draft\n\nRetest at stable temperature.");
  assert.deepEqual(draft.parents, [g.id]);
  assert.deepEqual(lab.current(), { state: "current", revision: draft }, "local work stays readable");
  assert.deepEqual(lab.observation(), { state: "incomplete", heads: [draft.id], pending: [later.id] });

  admit(lab, first);
  assert.ok(["admitted", "duplicate"].includes(lab.receive(later)));
  const heads = [draft.id, later.id].sort();
  assert.deepEqual(lab.observation(), { state: "conflict", heads });
  const approved = lab.write(heads, g.path, "# Reviewed log\n\nRetest at stable temperature.\nTolerance: 5 mV");
  assert.deepEqual(approved.parents, heads);
  assert.deepEqual(lab.heads, [approved.id]);
});
