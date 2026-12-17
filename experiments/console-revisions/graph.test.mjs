import test from "node:test";
import assert from "node:assert/strict";
import { Replica, revision } from "./graph.mjs";
const genesis = (origin = "shared") => revision({ project: "cold-chain", document: "manual", origin,
  path: "rules.md", body: "# 温控\n上限 8°C\n复核封签" });

test("three heads, optimistic resolve, and immutable evidence after relocation", () => {
  const g = genesis(); const [a, b, c] = [1, 2, 3].map(() => new Replica(g));
  const pinned = a.cite(g.id, 3, 3);
  const x = a.write(a.heads, g.path, "# 温控\n上限 6°C\n复核封签");
  const y = b.write(b.heads, g.path, "# 温控\n上限 10°C\n复核封签");
  const z = c.write(c.heads, "冷藏.md", g.body);
  assert.equal(a.receive(y), "admitted"); const observed = a.heads;
  assert.equal(a.receive(z), "admitted"); assert.throws(() => a.write(observed, "冷藏.md", "unpublished"), /HEAD_SET_CHANGED/);
  assert.equal(a.current().state, "conflict"); assert.equal(a.evidence(pinned).location, "conflict");
  const m = a.write(a.heads, "冷藏.md", "# 冷藏\n复核封签\n上限 6°C");
  assert.deepEqual(m.parents, [x.id, y.id, z.id].sort()); assert.equal(b.receive(m), "missing_parents");
  for (const v of [x, z, m]) assert.equal(b.receive(v), "admitted");
  assert.equal(b.receive(m), "duplicate"); assert.deepEqual(a.heads, b.heads);
  const e = b.evidence(pinned); assert.deepEqual(e.original, pinned); assert.equal(e.location, "candidate");
  assert.equal(e.candidate.revision, m.id); assert.equal(e.candidate.first, 2); assert.equal(e.original.first, 3);
  assert.throws(() => a.evidence({ ...pinned, blob: "wrong" }), /Citation mismatch/);
  a.write(a.heads, "冷藏.md", "复核封签\n复核封签"); assert.equal(a.evidence(pinned).location, "ambiguous");
});

test("delete/edit conflict never promotes disputed content; explicit tombstone retains history", () => {
  const g = genesis(); const a = new Replica(g), b = new Replica(g); const ref = a.cite(g.id, 2, 2);
  const edit = b.write(b.heads, g.path, "编辑"); const tombstone = a.write(a.heads, g.path, null);
  a.receive(edit); b.receive(tombstone); assert.deepEqual(a.current(), b.current());
  assert.equal(a.current().state, "conflict"); assert(!("revision" in a.current()));
  a.write(a.heads, g.path, null); assert.equal(a.current().state, "deleted");
  assert.deepEqual(a.evidence(ref), { original: ref, location: "deleted" });
});

test("unrelated genesis and children quarantined; corrupted data rejected without head change", () => {
  const g = genesis(); const foreign = genesis("independent"); const local = new Replica(g), other = new Replica(foreign);
  assert.equal(local.receive(foreign), "quarantined");
  assert.equal(local.receive(other.write(other.heads, g.path, "different")), "quarantined");
  assert.throws(() => local.receive({ ...g, body: "tampered" }), /Digest mismatch/);
  assert.deepEqual(local.heads, [g.id]); assert.throws(() => local.cite(foreign.id, 1, 1), /unavailable/);
});
