import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { selectPerspective } from "../dist/perspective.js";

const hash = "a".repeat(64);
const red = { id: "reviewer", label: "Review lens" };
const lead = { id: "maintainer", label: "Maintenance lens" };
const timestamp = "2026-12-16T19:30:00Z";

function row(id, opts = {}) {
  return { id, personaId: red.id, scope: "project", sourceId: "project-a", keywords: ["import", "数据"],
    recordedAt: timestamp, summary: "Verified in a prior drill.", applicability: "Only for local Markdown.",
    reference: { path: "tools/import/" + id + ".md", contentHash: hash }, ...opts };
}

function portable(id, opts = {}) {
  return { id, personaId: red.id, scope: "portable", allowedSourceIds: ["project-a"],
    keywords: ["import"], summary: "Curated reusable check.", applicability: "Not proof.",
    publicationId: "publication-" + id, ...opts };
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "pwiki-perspective-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const directory = join(home, "perspectives");
  const file = join(directory, "v1.json");
  function write(records, overrides = {}) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, personas: [red, lead], records, ...overrides }));
  }
  const choice = opts => selectPerspective({
    home, sourceId: "project-a", personaId: red.id, verifyReference: () => "unchanged", ...opts,
  });
  return { home, directory, file, write, choice };
}

test("filters before verifying and keeps portable publications free of foreign paths", t => {
  const { write, choice } = fixture(t);
  write([
    row("project-b", { sourceId: "project-b" }),
    row("wrong-persona", { personaId: lead.id }),
    row("restricted", { deviceId: "device-b" }),
    row("engineering", { deviceId: "device-a", engineeringPath: "tools" }),
    row("nearby", { reference: { path: "tools/importer/nearby.md", contentHash: hash } }),
    row("org-wide"),
    portable("portable"),
    portable("other-publication", { allowedSourceIds: ["project-b"] }),
  ]);
  const calls = [];
  const verifyReference = path => { calls.push(path); return "unchanged"; };
  const result = choice({ query: "数据 import", engineeringPath: "tools/import", deviceId: "device-a", verifyReference });
  assert.equal(result.state, "ready");
  assert.equal(result.advisory, true);
  assert.deepEqual(result.persona, red);
  assert.deepEqual(result.items.map(item => item.id), ["engineering", "org-wide", "portable"]);
  assert.deepEqual(calls, ["tools/import/engineering.md", "tools/import/org-wide.md"]);
  assert.equal(result.items[0].recordedAt, timestamp);
  assert.deepEqual(result.items[2], {
    id: "portable", scope: "portable", summary: "Curated reusable check.", applicability: "Not proof.",
    publicationId: "publication-portable",
  });
  assert.deepEqual(choice({ query: "importing tooling", verifyReference }).items, []);
  assert.deepEqual(choice({ query: "import", verifyReference }).items.map(item => item.id),
    ["nearby", "org-wide", "portable"]);
  assert.deepEqual(choice({ query: "import", engineeringPath: "tools/importer", verifyReference }).items.map(item => item.id),
    ["nearby", "portable"]);
});

test("withholds stale or unavailable text and respects relevance, budgets, and result cap", t => {
  const { write, choice } = fixture(t);
  write([
    row("stale", { summary: "Sensitive stale statement.", keywords: ["import", "数据", "third"] }),
    row("missing", { summary: "Sensitive missing statement.", keywords: ["import", "数据"] }),
    row("first", { summary: "A", applicability: "B" }),
    ...Array.from({ length: 11 }, (_, i) => row("z" + i, { summary: "C", applicability: "D" })),
  ]);
  const checked = [];
  const result = choice({
    query: "import 数据 third", budget: 4000,
    verifyReference(path) {
      checked.push(path);
      if (path.endsWith("stale.md")) return "review";
      if (path.endsWith("missing.md")) throw new Error("must not leak");
      return "unchanged";
    },
  });
  assert.deepEqual(result.withheld, [{ id: "stale", state: "review" }, { id: "missing", state: "unavailable" }]);
  assert(!JSON.stringify(result).includes("Sensitive"));
  assert(!JSON.stringify(result).includes("stale.md"));
  assert(!JSON.stringify(result).includes("missing.md"));
  assert.equal(result.items.length, 6);
  assert.equal(result.items[0].id, "first");
  const tiny = choice({ query: "import", budget: 3, verifyReference: path => { checked.push(path); return "unchanged"; } });
  assert.deepEqual(tiny.items.map(item => item.id), ["first"]);
  assert.equal(tiny.items[0].summary + tiny.items[0].applicability, "AB");
  assert.deepEqual(choice({ budget: 0, verifyReference: () => assert.fail("zero budget should not verify") }).items, []);
});

test("distinguishes absent and unknown configurations and rejects malformed profiles as a unit", t => {
  const { write, file, choice } = fixture(t);
  assert.equal(choice().state, "unconfigured");
  write([]);
  assert.equal(choice({ personaId: "unknown" }).state, "unknown_persona");
  write([row("only-other-project", { sourceId: "project-b" })]);
  assert.deepEqual(choice(), { state: "unknown_persona", sourceId: "project-a", advisory: true, items: [], withheld: [] });
  for (const records of [
    [row("good"), row("bad", { reference: { path: "../outside.md", contentHash: hash } })],
    [row("good"), row("bad", { recordedAt: "2026-12-16T19:30:00+01:00" })],
    [row("good"), row("good")],
    [row("good"), row("bad", { personaId: "unknown" })],
    [row("good"), portable("bad", { reference: { path: "foreign.md", contentHash: hash } })],
    [row("good"), portable("bad", { allowedSourceIds: ["*"] })],
  ]) {
    write(records);
    const result = choice({ verifyReference: () => assert.fail("bad config should not verify") });
    assert.equal(result.state, "unavailable");
    assert.deepEqual(result.items, []);
  }
  write([row("good")], { version: 2 });
  assert.equal(choice().state, "unavailable");
  writeFileSync(file, "x".repeat(257 * 1024));
  assert.equal(choice().state, "unavailable");
  writeFileSync(file, Buffer.from([255, 254, 0]));
  assert.equal(choice().state, "unavailable");
});

test("never follows a profile directory or file symlink", { skip: process.platform === "win32" }, t => {
  const { home, directory, file, choice } = fixture(t);
  const other = join(home, "untrusted");
  mkdirSync(other);
  writeFileSync(join(other, "v1.json"), JSON.stringify({ version: 1, personas: [red], records: [row("outside")] }));
  symlinkSync(other, directory, "dir");
  assert.equal(choice().state, "unavailable");
  rmSync(directory);
  mkdirSync(directory);
  symlinkSync(join(other, "v1.json"), file, "file");
  assert.equal(choice().state, "unavailable");
});

test("requires Unix owner control on registry and directory", { skip: process.platform === "win32" }, t => {
  const { directory, file, write, choice } = fixture(t);
  write([row("owner-only")]);
  chmodSync(file, 0o664);
  assert.equal(choice().state, "unavailable");
  chmodSync(file, 0o644);
  assert.equal(choice().state, "ready");
  chmodSync(directory, 0o777);
  assert.equal(choice().state, "unavailable");
  chmodSync(directory, 0o700);
  chmodSync(file, 0o600);
  assert.equal(choice().state, "ready");
});
