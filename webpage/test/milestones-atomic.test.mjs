import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { WikiEngine, markdownHash, milestoneOperation } from "@llangtop/pwiki-core";

test("injected receipt-write failure rolls back archive and leaves an idempotent retry", async t => {
  const root = await mkdtemp(join(tmpdir(), "pwiki-atomic-close-"));
  const home = join(root, "state");
  const source = join(root, "source");
  await mkdir(source);
  const raw = "# Intake\n\nOriginal evidence: MAGPINE.\n";
  await writeFile(join(source, "intake.md"), raw);
  const engine = new WikiEngine({ basePath: home, backgroundEmbeddings: false });
  t.after(async () => {
    await engine.dispose();
    await rm(root, { recursive: true, force: true });
  });
  engine.addSource(source);
  await engine.loadSource(source, { keywordOnly: true });
  const sourceId = engine.sourceRefs.find(s => s.path === source).id;
  const invoke = args => milestoneOperation(engine, {sourceId, ...args});
  const id = "warehouse-intake";
  const saved = invoke({op:"save", id, expectedVersion:0, requestId:"create-intake", title:"Warehouse intake",
    notes:"Keep the exact receipt.", items:[{id:"proof",text:"Scan completed",state:"done",evidence:{path:"intake.md",contentHash:markdownHash(raw)}}]});
  const close = {op:"close",id,expectedVersion:saved.version,requestId:"close-intake",reason:"completed"};
  const fault = new Database(join(source, ".pwiki", "milestones-v2.sqlite3"));
  try {
    // The trigger aborts the second write, after the UPDATE changed status, but
    // before the transaction can expose a closed archive and successful receipt.
    fault.exec(`CREATE TRIGGER halt_receipt BEFORE INSERT ON milestone_requests
      WHEN NEW.request='close-intake' BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END`);
    assert.throws(() => invoke(close), /injected receipt failure/);
    assert.equal(invoke({op:"read",id}).version, saved.version);
    assert.deepEqual(invoke({op:"list",view:"history"}).items, []);
    assert.equal(fault.prepare("SELECT count(*) AS n FROM milestone_requests WHERE request=?").get(close.requestId).n, 0);
    fault.exec("DROP TRIGGER halt_receipt");
  } finally { fault.close(); }
  const receipt = invoke(close);
  assert.equal(receipt.version, saved.version + 1);
  assert.deepEqual(invoke(close), receipt);
  const archived = invoke({op:"read",id,view:"history"});
  assert.equal(archived.status,"closed");
  assert.equal(archived.items[0].evidence.content, raw);
  assert.equal(archived.items[0].evidence.contentHash, markdownHash(raw));
});
