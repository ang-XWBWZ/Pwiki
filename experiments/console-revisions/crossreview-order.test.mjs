// Black-box, in-memory W2/W3 checks. A receipt is not a network, a signature,
// an authenticated peer, a persisted queue, or a globally complete inventory.
import assert from "node:assert/strict";
import test from "node:test";
import { Replica, revision } from "./graph.mjs";
import { dependencyReview } from "./professional-bench.mjs";

const genesis = (identity = {}) => revision({ project: "calibration-lab", document: "meter-spec",
  origin: "lab-a", path: "specs/old.md", body: "# Meter\nTolerance: 2 mV", ...identity });
const edit = (parent, body, path = parent.path) => revision({ ...parent, parents: [parent.id], body, path });
const review = (replica, ref) => dependencyReview({ [ref.document]: ref.id }, new Map([[ref.document, replica]]));

test("a known but undelivered ancestry must not pass a revision dependency check", () => {
  const g = genesis(), a = new Replica(g), historical = a.cite(g.id, 2, 2);
  const b = edit(g, "# Meter\nTolerance: 4 mV");
  const c = edit(b, "# Meter\nTolerance: 6 mV");
  assert.equal(review(a, g).state, "unchanged");
  assert.equal(a.receive(c), "missing_parents");
  assert.equal(review(a, g).state, "review", "the old local head is not an all-clear for this dependency");
  assert.equal(a.current().revision.id, g.id, "the local head remains readable");
  assert.equal(a.evidence(historical).location, "incomplete", "local evidence cannot establish a global current location");
  assert.deepEqual(a.cite(g.id, 2, 2), historical, "a gap must not erase original evidence");
  assert.equal(a.receive(b), "admitted");
  assert.ok(["admitted", "duplicate"].includes(a.receive(c))); // caller replay or automatic delivery
  assert.equal(a.current().revision.id, c.id);
  assert.equal(review(a, c).state, "unchanged");
  assert.equal(review(a, g).state, "review");
  assert.deepEqual(a.evidence(historical).original, historical);
});

test("replaying just one orphan does not clear an unrelated gap on the same document", () => {
  const g = genesis(), a = new Replica(g);
  const b1 = edit(g, "laboratory B"), b2 = edit(b1, "B recalibrated");
  const c1 = edit(g, "laboratory C"), c2 = edit(c1, "C recalibrated");
  assert.equal(a.receive(b2), "missing_parents");
  assert.equal(a.receive(c2), "missing_parents");
  assert.equal(a.receive(b1), "admitted");
  assert.ok(["admitted", "duplicate"].includes(a.receive(b2)));
  assert.equal(review(a, b2).state, "review", "C still lacks an ancestor");
  assert.equal(a.receive(c1), "admitted");
  assert.ok(["admitted", "duplicate"].includes(a.receive(c2)));
  assert.equal(a.current().state, "conflict");
  const merged = a.write(a.heads, g.path, "explicit review completed");
  assert.equal(review(a, merged).state, "unchanged");
});

test("quarantining a different lineage does not leave the accepted document stuck in review", () => {
  const g = genesis(), a = new Replica(g);
  const other = genesis({ project: "foreign-project" }), child = edit(other, "foreign changes");
  assert.equal(a.receive(child), "quarantined");
  assert.equal(review(a, g).state, "unchanged");
  // Before the second parent arrives this looks like a local revision with a gap.
  const foreignRoot = genesis({ body: "a different genesis under the same labels" });
  const mixed = revision({ ...g, parents: [g.id, foreignRoot.id], body: "two roots" });
  assert.equal(a.receive(mixed), "missing_parents");
  assert.equal(review(a, g).state, "review");
  assert.equal(a.receive(foreignRoot), "quarantined");
  assert.equal(a.receive(mixed), "quarantined");
  assert.deepEqual(a.heads, [g.id]);
  assert.equal(review(a, g).state, "unchanged");
});

test("a renamed and shifted source returns both historical and candidate path without rewriting the pin", () => {
  const g = genesis(), a = new Replica(g), ref = a.cite(g.id, 2, 2);
  const fresh = edit(g, "# Appendix\nStatus: current\nTolerance: 2 mV", "calibration/limit.md");
  a.receive(fresh);
  const result = a.evidence(ref);
  assert.equal(result.location, "candidate");
  assert.equal(result.original.path, g.path);
  assert.equal(result.original.revision, g.id);
  assert.equal(result.original.first, 2);
  assert.equal(result.candidate.path, fresh.path);
  assert.equal(result.candidate.revision, fresh.id);
  assert.equal(result.candidate.first, 3);
  assert.throws(() => a.evidence({ ...ref, path: fresh.path }), "the caller cannot relabel historical evidence");
});

test("an empty separator cannot relocate, yet a meaningful span containing it can", () => {
  for (const separator of ["", "  ", "\t"]) {
    const g = genesis({ body: "# Archive\n" + separator + "\nMeter C" }), a = new Replica(g);
    let blank;
    try { blank = a.cite(g.id, 2, 2); }
    catch (error) { assert.match(error.message, /empty evidence/i); }
    const legacy = Object.freeze({ project: g.project, document: g.document, revision: g.id,
      blob: g.blob, first: 2, last: 2, excerpt: separator }); // actual pre-path wire format
    const archived = a.evidence(legacy);
    assert.equal(archived.location, "original");
    assert.equal(archived.original.path, g.path);
    assert.equal(archived.original.excerpt, separator);
    assert.throws(() => a.evidence({ ...legacy, path: "other.md" }));
    const span = a.cite(g.id, 2, 3);
    a.receive(edit(g, "# Replacement\nContents reorganized\n" + separator + "\nMeter C"));
    if (blank) { // preserving such a historical pin must never produce a new location
      const located = a.evidence(blank);
      assert.deepEqual(located.original, blank);
      assert.ok(!located.candidate);
      assert.notEqual(located.location, "candidate");
    }
    const afterMove = a.evidence(legacy);
    assert.equal(afterMove.location, "missing");
    assert.deepEqual(afterMove.original, archived.original);
    assert.equal("candidate" in afterMove, false);
    const result = a.evidence(span);
    assert.deepEqual(result.original, span);
    assert.equal(result.location, "candidate");
    assert.equal(result.candidate.first, 3);
  }
});

test("accepted revision text round-trips as UTF-8; unmatched surrogate halves are not valid source bytes", () => {
  const g = genesis({ body: "Valid supplementary plane: \u{1F9EA}" });
  const a = new Replica(g);
  assert.equal(a.cite(g.id, 1, 1).excerpt, g.body);
  for (const body of ["x\uD800y", "x\uDFFFy"]) {
    assert.notEqual(Buffer.from(body, "utf8").toString("utf8"), body);
    assert.throws(() => a.write(a.heads, g.path, body), "do not assign a UTF-8 blob to text that does not round-trip");
    assert.deepEqual(a.heads, [g.id]);
  }
  const replacement = a.write(a.heads, g.path, "x\uFFFDy");
  assert.equal(a.cite(replacement.id, 1, 1).excerpt, "x\uFFFDy");
});

test("quarantined ancestry clears indirect pending descendants without replay or changing the valid head", () => {
  const g = genesis(), a = new Replica(g), ref = a.cite(g.id, 2, 2);
  const detached = genesis({ body: "different historical root" });
  const h1 = edit(detached, "first detached change"), h2 = edit(h1, "second detached change");
  const mixed = revision({ ...g, parents: [g.id, h2.id], body: "late mixed lineage" });
  for (const v of [mixed, h2, h1]) assert.equal(a.receive(v), "missing_parents");
  assert.equal(review(a, g).state, "review");
  assert.equal(a.receive(detached), "quarantined");
  assert.equal(review(a, g).state, "unchanged", "quarantining the known foreign root invalidates the entire pending subtree");
  assert.deepEqual(a.heads, [g.id]);
  assert.deepEqual(a.evidence(ref), {original: ref, location: "original"});
  for (const v of [mixed, h2, h1]) assert.equal(a.receive(v), "quarantined");
  assert.deepEqual(a.heads, [g.id]);
});
