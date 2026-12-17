import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Replica, revision } from "./graph.mjs";

const procedures = "# 冷却水泵交接\r\n采样周期：5 分钟\r\n流量连续两次低于 20 L/min 时停泵\r\n记录当班设备状态";
const evidenceLines = "采样周期：5 分钟\n流量连续两次低于 20 L/min 时停泵";
const genesis = (overrides = {}) => revision({ project: "building-ops", document: "pump-handoff",
  origin: "tower-a", path: "运维/泵站.md", body: procedures, ...overrides });

function shuffle(values, seed) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 0x100000000) * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

test("foreign project, document and origin remain isolated even at the same path and body", () => {
  const g = genesis(), a = new Replica(g), ref = a.cite(g.id, 2, 3);
  for (const override of [{ project: "factory-ops" }, { document: "spare-pump" }, { origin: "tower-b" }]) {
    const unrelated = genesis(override), b = new Replica(unrelated);
    const foreignEdit = b.write(b.heads, g.path, g.body);
    assert.equal(unrelated.blob, g.blob);
    assert.notEqual(unrelated.id, g.id);
    // A well-formed mixed-lineage revision arrives before we know its foreign parent.
    const mixed = revision({ ...g, parents: [g.id, foreignEdit.id] });
    assert.equal(a.receive(mixed), "missing_parents");
    assert.equal(a.receive(foreignEdit), "quarantined");
    assert.equal(a.receive(unrelated), "quarantined");
    assert.equal(a.receive(mixed), "quarantined");
    assert.throws(() => a.evidence(b.cite(unrelated.id, 2, 3)), /unavailable/);
    assert.throws(() => b.evidence(ref), /unavailable/);
    assert.deepEqual(a.heads, [g.id]);
    assert.deepEqual(b.heads, [foreignEdit.id]);
  }
});

test("a late rename reopens an earlier edit/delete resolution; stale two-head action never publishes", () => {
  const g = genesis(), a = new Replica(g), b = new Replica(g), c = new Replica(g);
  const ref = a.cite(g.id, 2, 3);
  const edit = a.write(a.heads, g.path, procedures.replace("20 L/min", "18 L/min"));
  const deletion = b.write(b.heads, g.path, null);
  const rename = c.write(c.heads, "交接/冷却水泵.md", procedures);
  a.receive(deletion);
  const observed = a.heads;
  const early = new Replica(g);
  for (const event of [edit, deletion]) assert.equal(early.receive(event), "admitted");
  const prior = early.write(observed, g.path, null);
  a.receive(rename);
  assert.deepEqual(a.heads, [edit.id, deletion.id, rename.id].sort());
  assert.throws(() => a.write(observed, g.path, null), /HEAD_SET_CHANGED/);
  assert.equal(a.receive(prior), "admitted");
  assert.deepEqual(a.current(), { state: "conflict", heads: [prior.id, rename.id].sort() });
  assert.deepEqual(a.evidence(ref), { original: ref, location: "conflict" });
});

test("independent approvals of the same conflict are not globally final", () => {
  const g = genesis(), a = new Replica(g), b = new Replica(g);
  const edit = a.write(a.heads, g.path, procedures.replace("20 L/min", "18 L/min"));
  const deletion = b.write(b.heads, g.path, null);
  a.receive(deletion);
  b.receive(edit);
  const aResolution = a.write(a.heads, g.path, edit.body);
  const bResolution = b.write(b.heads, g.path, null);
  assert.equal(a.current().state, "current");
  assert.equal(b.current().state, "deleted");
  assert.deepEqual(aResolution.parents, bResolution.parents);
  assert.equal(a.receive(bResolution), "admitted");
  assert.equal(b.receive(aResolution), "admitted");
  assert.deepEqual(a.current(), { state: "conflict", heads: [aResolution.id, bResolution.id].sort() });
  assert.deepEqual(a.current(), b.current());
  assert.throws(() => b.write(bResolution.parents, g.path, null), /HEAD_SET_CHANGED/);
  const decided = a.write(a.heads, g.path, aResolution.body);
  assert.equal(b.receive(decided), "admitted");
  assert.deepEqual(a.current(), b.current());
});

test("version hash, original lines and selected excerpt remain exact across renames, edits and duplicates", () => {
  const g = genesis(), a = new Replica(g);
  const ref = a.cite(g.id, 2, 3);
  assert.equal(ref.blob, createHash("sha256").update(procedures).digest("hex"));
  assert.equal(ref.excerpt, evidenceLines);
  assert.deepEqual(a.evidence(ref), { original: ref, location: "original" });
  const moved = a.write(a.heads, "交接/冷却水泵.md", `# 当班\n\n${evidenceLines}\n采样周期：5 分钟`);
  assert.notEqual(moved.blob, ref.blob);
  assert.deepEqual(a.evidence(ref), { original: ref, location: "candidate", candidate: a.cite(moved.id, 3, 4) });
  assert.throws(() => a.evidence({ ...ref, first: 1 }), /Citation mismatch/);
  a.write(a.heads, moved.path, `${evidenceLines}\n\n${evidenceLines}`);
  assert.deepEqual(a.evidence(ref), { original: ref, location: "ambiguous" });
  a.write(a.heads, moved.path, `${evidenceLines.replace("20 L/min", "18 L/min")}\n备注保留历史版本`);
  assert.deepEqual(a.evidence(ref), { original: ref, location: "missing" });
  a.write(a.heads, moved.path, null);
  assert.deepEqual(a.evidence(ref), { original: ref, location: "deleted" });
});

test("256 seeded delivery schedules converge with full replay, duplicates and missing-parent retries", t => {
  const g = genesis(), a = new Replica(g), b = new Replica(g), c = new Replica(g);
  const a1 = a.write(a.heads, g.path, procedures.replace("20 L/min", "18 L/min"));
  const a2 = a.write(a.heads, g.path, `${a1.body}\n签收：设备组`);
  const b1 = b.write(b.heads, g.path, null);
  const c1 = c.write(c.heads, "交接/冷却水泵.md", g.body);
  const c2 = c.write(c.heads, c1.path, `# 交接\n${evidenceLines}\n记录当班设备状态`);
  for (const event of [b1, c1, c2]) assert.equal(a.receive(event), "admitted");
  const merged = a.write(a.heads, c2.path, c2.body);
  const published = a.write(a.heads, merged.path, `# 运维通告\n${merged.body}`);
  const events = [a1, a2, b1, c1, c2, merged, published];
  const ref = a.cite(g.id, 2, 3);
  const seed = 0x20261217;
  const schedules = new Set();
  let blocked = 0, duplicates = 0;
  for (let run = 0; run < 256; run++) {
    const replaySeed = Math.imul(seed + run, 0x9e3779b1) >>> 0;
    const label = `seed ${replaySeed}`;
    const replica = new Replica(g), accepted = new Map([[g.id, g]]);
    let pending = shuffle([...events, a1, b1, merged], replaySeed);
    schedules.add(pending.map(v => v.id).join(","));
    for (let pass = 0; pending.length; pass++) {
      const retry = [];
      for (const event of pending) {
        const expected = accepted.has(event.id) ? "duplicate" :
          event.parents.every(parent => accepted.has(parent)) ? "admitted" : "missing_parents";
        assert.equal(replica.receive(structuredClone(event)), expected, label);
        if (expected === "missing_parents") { retry.push(event); blocked++; }
        if (expected === "duplicate") duplicates++;
        if (expected === "admitted") accepted.set(event.id, event);
        // Verify every intermediate state, including returning from a late tombstone or branch.
        const parents = new Set([...accepted.values()].flatMap(v => v.parents));
        const heads = [...accepted.keys()].filter(id => !parents.has(id)).sort();
        assert.deepEqual(replica.heads, heads, label);
        const current = replica.current();
        if (heads.length > 1) assert.deepEqual(current, { state: "conflict", heads }, label);
        else if (accepted.get(heads[0]).body === null) assert.deepEqual(current, { state: "deleted" }, label);
        else assert.deepEqual(current, { state: "current", revision: accepted.get(heads[0]) }, label);
      }
      assert(retry.length < pending.length, `${label}, stalled pass ${pass}`);
      pending = retry;
    }
    assert.deepEqual(replica.current(), a.current(), label);
    assert.deepEqual(replica.evidence(ref), a.evidence(ref), label);
    for (const v of events.filter(v => v.body !== null)) assert.deepEqual(replica.cite(v.id, 1, 1), a.cite(v.id, 1, 1), label);
  }
  assert.equal(schedules.size, 256);
  assert(blocked > 256, "exercise missing-parent retries repeatedly");
  assert.equal(duplicates, 256 * 3);
  t.diagnostic(`${schedules.size} distinct schedules, ${blocked} missing-parent receipts, ${duplicates} duplicates`);
});
