// Milestones own *claims and associations*, not the source Markdown. Closing
// one therefore cannot hide a document legitimately referenced by another.
import Database from "better-sqlite3";
import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import type { WikiEngine } from "../WikiEngine.js";
import { wikiHome } from "../config.js";
import { markdownHash } from "./parser.js";

export type MilestoneErrorCode = "INVALID_REQUEST" | "NOT_FOUND" | "UNKNOWN_SOURCE" | "VERSION_CONFLICT" | "ALREADY_CLOSED" | "REQUEST_ID_REUSED" | "OPEN_ITEMS" | "EVIDENCE_CHANGED" | "FOLLOWUP_REQUIRED" | "EVIDENCE_TOO_LARGE" | "SNAPSHOT_UNAVAILABLE" | "TRANSFER_CONFLICT" | "TRANSFER_CAPACITY" | "LEDGER_UNSAFE";
export class MilestoneError extends Error {
  constructor(public readonly code: MilestoneErrorCode, message: string, public readonly status = 400) {
    super(message); this.name = "MilestoneError";
  }
}
const fail = (code: MilestoneErrorCode, message: string, status = 400): never => { throw new MilestoneError(code, message, status); };
type Dict = Record<string, unknown>;
type Purpose = "acceptance" | "historical";
type Ref = { path: string; contentHash: string; purpose: Purpose; captured?: true };
type Item = { id: string; origin?: {milestoneId:string;itemId:string}; text: string; state: "open" | "done" | "cancelled"; evidence?: Ref };
type Reason = "completed" | "cancelled" | "transferred";
type RecordBody = { notes: string; items: Item[] };
type Row = { source: string; id: string; title: string; engineering: string; version: number; status: "active" | "closed"; created: string; updated: string; closed: string | null; reason: Reason | null; followup: string | null; body: string };
type Head = Omit<Row, "body">;
type View = "current" | "history" | "all";
const LIMIT = { items: 128, title: 240, engineering: 240, notes: 64_000, text: 16_000, path: 1024, scope: 128, blob: 512 * 1024, record: 2 * 1024 * 1024 };
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const HASH = /^[a-f0-9]{64}$/;
function object(value: unknown, label: string): Dict {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("INVALID_REQUEST", label + " must be an object");
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return fail("INVALID_REQUEST", label + " must be a plain object");
  return value as Dict;
}
function keys(d: Dict, allowed: string[]) {
  if (Object.keys(d).some(k => !allowed.includes(k))) fail("INVALID_REQUEST", "Unsupported field for this operation");
}
function str(v: unknown, label: string, max: number, blank = false): string {
  if (typeof v !== "string" || (!blank && !v.trim()) || v.includes("\0") || v.length > max)
    return fail("INVALID_REQUEST", "Invalid " + label);
  return v;
}
function id(v: unknown): string { return typeof v === "string" && ID.test(v) ? v : fail("INVALID_REQUEST", "Invalid identifier"); }
function num(v: unknown, label: string, min: number, max: number): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : fail("INVALID_REQUEST", "Invalid " + label);
}
function choice<T extends string>(v: unknown, set: readonly T[], name: string): T {
  return set.includes(v as T) ? v as T : fail("INVALID_REQUEST", "Invalid " + name);
}
function iso(v: unknown): string {
  const s = str(v, "UTC date", 32);
  // Date-only bounds mean UTC midnight; end is exclusive.
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)?$/.test(s)) return fail("INVALID_REQUEST", "Use an ISO UTC date");
  const t = Date.parse(s);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== s.slice(0, 10)) return fail("INVALID_REQUEST", "Invalid date");
  return new Date(t).toISOString();
}
function evidence(value: unknown): Ref {
  const d = object(value, "evidence");
  keys(d, ["path", "contentHash", "purpose"]);
  const path = str(d.path, "evidence path", LIMIT.path);
  if (/[\\:\x00-\x1f]/.test(path) || path.split("/").some(p => !p || p.startsWith(".") || p === "node_modules") || !path.endsWith(".md"))
    return fail("INVALID_REQUEST", "Use a visible, source-relative Markdown path");
  if (typeof d.contentHash !== "string" || !HASH.test(d.contentHash)) return fail("INVALID_REQUEST", "Expected a lowercase SHA-256 contentHash");
  const purpose: Purpose = d.purpose === undefined ? "acceptance" : choice(d.purpose, ["acceptance", "historical"], "evidence purpose");
  return { path, contentHash: d.contentHash, purpose };
}
function items(value: unknown): Item[] {
  if (!Array.isArray(value) || value.length > LIMIT.items) return fail("INVALID_REQUEST", "Invalid items array");
  const seen = new Set<string>();
  return value.map(x => {
    const d = object(x, "item"); keys(d, ["id", "text", "state", "evidence"]);
    const key = id(d.id); if (seen.has(key)) return fail("INVALID_REQUEST", "Duplicate item ID"); seen.add(key);
    return { id: key, text: str(d.text, "item text", LIMIT.text),
      state: choice(d.state, ["open", "done", "cancelled"] as const, "item state"),
      ...(d.evidence === undefined ? {} : { evidence: evidence(d.evidence) }) };
  });
}
function summary(r: Head) {
  return { sourceId: r.source, id: r.id, title: r.title, engineering: r.engineering, version: r.version,
    status: r.status, createdAt: r.created, updatedAt: r.updated,
    ...(r.closed ? { closedAt: r.closed, reason: r.reason, ...(r.followup ? { followupId: r.followup } : {}) } : {}) };
}
const schema = `
CREATE TABLE IF NOT EXISTS milestones(
  source TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, engineering TEXT NOT NULL,
  version INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','closed')),
  created TEXT NOT NULL, updated TEXT NOT NULL, closed TEXT, reason TEXT, followup TEXT, body TEXT NOT NULL,
  PRIMARY KEY(source,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS milestone_timeline ON milestones(source,status,updated,id);
CREATE TABLE IF NOT EXISTS milestone_objects(source TEXT NOT NULL, digest TEXT NOT NULL, content TEXT NOT NULL,
  PRIMARY KEY(source,digest)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS milestone_requests(source TEXT NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, receipt TEXT NOT NULL,
  PRIMARY KEY(source,request)) WITHOUT ROWID;`;
type Db = Database.Database;
function fetchRow(db: Db, source: string, key: string): Row | undefined {
  return db.prepare("SELECT * FROM milestones WHERE source=? AND id=?").get(source, key) as Row | undefined;
}
function live(engine: WikiEngine, source: string, ref: Ref): string | null {
  const r = engine.readEntry(ref.path, source);
  return r && r.entry.relPath === ref.path && markdownHash(r.content) === ref.contentHash ? r.content : null;
}
function blob(db: Db, source: string, ref: Ref): string | undefined {
  if (!ref.captured) return undefined;
  const row = db.prepare("SELECT content FROM milestone_objects WHERE source=? AND digest=?").get(source, ref.contentHash) as {content: string} | undefined;
  if (!row || markdownHash(row.content) !== ref.contentHash) return fail("SNAPSHOT_UNAVAILABLE", "A retained evidence object is missing or damaged", 503);
  return row.content;
}
function visibleItem(engine: WikiEngine, db: Db, r: Row, item: Item, hydrate = true) {
  const ref = item.evidence;
  if (!ref) return { ...item };
  const {captured: _captured, ...identity} = ref;
  const past = r.status === "closed" || ref.purpose === "historical";
  const current = past ? null : live(engine, r.source, ref);
  const state = !ref.captured ? "missing" : past ? "historical" : current !== null ? "verified" : "review";
  const content = hydrate && (past || state === "verified") ? blob(db, r.source, ref) : undefined;
  return { ...item, text: !past && state !== "verified" ? "" : item.text,
    evidence: { ...identity, state, ...(content === undefined ? {} : {content,contentKind:"source_snapshot" as const}) } };
}
function expose(engine: WikiEngine, db: Db, r: Row, edit: boolean) {
  const b = JSON.parse(r.body) as RecordBody;
  return { ...summary(r), notes: b.notes, items: b.items.map(i => {
    const item = visibleItem(engine, db, r, i);
    return edit && !item.text ? {...item, draftText:i.text} : item;
  }) };
}

type Scope = { sourceId: string; view: View; ids?: string[]; engineering?: string; from?: string; to?: string; timeField?: "started" | "activity" | "closed" };
function makeScope(d: Dict, source: string, isSearch: boolean): Scope {
  const view: View = d.view === undefined ? "current" : choice(d.view, isSearch ? ["current","history"] : ["current","history","all"], "view");
  if (d.allHistory !== undefined && (typeof d.allHistory !== "boolean" || !isSearch || view !== "history"))
    fail("INVALID_REQUEST", "allHistory is only for explicit archive search");
  let ids: string[] | undefined;
  if (d.ids !== undefined) {
    if (!Array.isArray(d.ids) || d.ids.length > LIMIT.scope) return fail("INVALID_REQUEST", "Invalid selected IDs");
    ids = [...new Set(d.ids.map(id))];
  }
  if (view === "history" && isSearch && ids === undefined && d.allHistory !== true)
    fail("INVALID_REQUEST", "Select archive IDs or explicitly set allHistory");
  if (d.allHistory === true && ids !== undefined) fail("INVALID_REQUEST", "Select IDs or allHistory, not both");
  const scope: Scope = { sourceId: source, view, ...(ids === undefined ? {} : { ids }),
    ...(d.engineering === undefined ? {} : {engineering: str(d.engineering, "engineering", LIMIT.engineering, true)}),
    ...(d.from === undefined ? {} : {from: iso(d.from)}), ...(d.to === undefined ? {} : {to: iso(d.to)}),
    ...(d.timeField === undefined ? {} : {timeField: choice(d.timeField, ["started","activity","closed"] as const, "time field")}) };
  if (scope.from && scope.to && scope.from >= scope.to) fail("INVALID_REQUEST", "Time window must be increasing");
  return scope;
}
function queryRows(db: Db, scope: Scope, bodies: boolean, offset: number, count: number) {
  const conditions = ["source=?"]; const args: (string | number)[] = [scope.sourceId];
  const add = (sql: string, value: string | number) => { conditions.push(sql); args.push(value); };
  if (scope.view !== "all") add("status=?", scope.view === "current" ? "active" : "closed");
  if (scope.engineering !== undefined) add("engineering=?", scope.engineering);
  if (scope.ids !== undefined) {
    conditions.push(scope.ids.length ? "id IN (" + scope.ids.map(() => "?").join(",") + ")" : "0");
    args.push(...scope.ids);
  }
  const time = scope.timeField === "started" ? "created" : scope.timeField === "closed" || (!scope.timeField && scope.view === "history") ? "closed" : "updated";
  if (time === "closed") conditions.push("closed IS NOT NULL");
  if (scope.from) add(time + ">=?", scope.from);
  if (scope.to) add(time + "<?", scope.to);
  const select = bodies ? "*" : "source,id,title,engineering,version,status,created,updated,closed,reason,followup";
  return db.prepare("SELECT " + select + " FROM milestones WHERE " + conditions.join(" AND ") + " ORDER BY " + time + " DESC,id ASC LIMIT ? OFFSET ?")
    .iterate(...args, count, offset);
}
function readOperation(engine: WikiEngine, db: Db | undefined, source: string, op: string, d: Dict): unknown {
  if (op === "read") {
    keys(d, ["op","sourceId","id","view","edit"]);
    const key = id(d.id);
    const view = d.view === undefined ? "current" : choice(d.view, ["current","history"], "view");
    if (d.edit !== undefined && (typeof d.edit !== "boolean" || (d.edit && view !== "current"))) fail("INVALID_REQUEST","Draft editing requires current view");
    const r = db && fetchRow(db, source, key);
    if (!r || ((view === "current") !== (r.status === "active"))) return fail("NOT_FOUND", "Not found in selected scope", 404);
    return expose(engine, db!, r, d.edit === true);
  }
  keys(d, ["op","sourceId","view","engineering","ids","from","to","timeField","limit","offset",...(op === "search" ? ["q","allHistory"] : [])]);
  const scope = makeScope(d, source, op === "search");
  const limit = d.limit === undefined ? 50 : num(d.limit, "limit", 1, 100);
  const offset = d.offset === undefined ? 0 : num(d.offset, "offset", 0, 1_000_000);
  const results: unknown[] = [];
  if (op === "list" && db) {
    for (const row of queryRows(db, scope, false, offset, limit+1)) results.push(summary(row as Head));
  }
  if (op === "search") {
    const query = str(d.q, "query", 500).trim().toLowerCase();
    let skipped = 0;
    if (db) outer: for (const row of queryRows(db, scope, true, 0, -1)) {
      const r = row as Row, b = JSON.parse(r.body) as RecordBody;
      const add = (field: string, text: string, itemId?: string, itemState?: string, evidenceState?: string) => {
        const at = text.toLowerCase().indexOf(query); if (at < 0) return;
        if (skipped++ < offset) return;
        results.push({id:r.id, milestoneId:r.id, sourceId:r.source, version:r.version, title:r.title, status:r.status, field,
          ...(itemId === undefined ? {} : {itemId,itemState,...(evidenceState ? {evidenceState} : {})}), snippet:text.slice(Math.max(0,at-60),at+query.length+120)});
      };
      add("title",r.title); add("notes",b.notes);
      if (results.length > limit) break;
      for (const raw of b.items) {
        if (r.status === "active" && !raw.text.toLowerCase().includes(query)) continue;
        const item = visibleItem(engine, db, r, raw, r.status === "closed");
        // Historical citations attached to an active draft remain visible when
        // explicitly opening it; they are never a current search result.
        if (r.status === "active" && item.evidence && (!("state" in item.evidence) || item.evidence.state !== "verified")) continue;
        const state = item.evidence && "state" in item.evidence ? String(item.evidence.state) : undefined;
        add("item",item.text,item.id,item.state,state);
        if (item.evidence && "content" in item.evidence && typeof item.evidence.content === "string") add("evidence",item.evidence.content,item.id,item.state,state);
        if (results.length > limit) break outer;
      }
    }
  }
  return {scope, items:results.slice(0,limit), nextOffset:results.length > limit ? offset+limit : null};
}

function writeOperation(engine: WikiEngine, db: Db, source: string, op: "save" | "close", d: Dict) {
  const shared = ["op","sourceId","id","requestId","expectedVersion"];
  keys(d, [...shared, ...(op === "save" ? ["title","engineering","notes","items"] : ["reason","followupId"])]);
  const key = id(d.id), request = id(d.requestId), version = num(d.expectedVersion,"expectedVersion",0,Number.MAX_SAFE_INTEGER - 1);
  // Normalize validated, whitelisted fields before hashing; callers can safely
  // retry a request with JSON properties in a different order.
  const draft = op === "save" ? { title:str(d.title,"title", LIMIT.title), engineering:d.engineering === undefined ? "" : str(d.engineering,"engineering", LIMIT.engineering,true),
    notes:d.notes === undefined ? "" : str(d.notes,"notes", LIMIT.notes,true), items:items(d.items) } : null;
  const reason: Reason | undefined = op === "close" ? choice(d.reason, ["completed","cancelled","transferred"] as const, "close reason") : undefined;
  const followup = d.followupId === undefined ? null : id(d.followupId);
  if (followup !== null && reason !== "transferred") return fail("INVALID_REQUEST","followupId belongs to a transfer");
  const data = JSON.stringify({op,key,version,draft,reason,followup});
  if (Buffer.byteLength(data) > LIMIT.record) return fail("EVIDENCE_TOO_LARGE","Milestone too large",413);
  const digest = markdownHash(data);
  const previous = db.prepare("SELECT digest,receipt FROM milestone_requests WHERE source=? AND request=?").get(source,request) as {digest:string;receipt:string} | undefined;
  if (previous) {
    if (previous.digest !== digest) return fail("REQUEST_ID_REUSED","Request ID already used for a different mutation",409);
    return JSON.parse(previous.receipt);
  }
  const r = fetchRow(db,source,key);
  if (r?.status === "closed") return fail("ALREADY_CLOSED","This archive is immutable",409);
  if ((r?.version ?? 0) !== version) return fail("VERSION_CONFLICT","Milestone changed; read it again before submitting",409);
  const now = new Date().toISOString(), created = r?.created ?? now;
  if (draft) {
    const prev = new Map<string,Ref>();
    const origins = new Map<string,NonNullable<Item["origin"]>>();
    if (r) for (const item of (JSON.parse(r.body) as RecordBody).items) {
      if (item.origin) origins.set(item.id,item.origin);
      if (item.evidence?.captured) prev.set(JSON.stringify([item.evidence.path,item.evidence.contentHash]),item.evidence);
    }
    // No deduplication across projects. A digest is not permission to read
    // arbitrary previous blobs; reuse only previously verified associations.
    let total = Buffer.byteLength(data);
    for (const item of draft.items) {
      const origin = origins.get(item.id); if (origin) item.origin = origin;
      const ref = item.evidence; if (!ref) continue;
      const old = prev.get(JSON.stringify([ref.path,ref.contentHash]));
      const content = old ? blob(db,source,old) ?? null : live(engine,source,ref);
      if (content === null) continue;
      const bytes = Buffer.byteLength(content); total += bytes;
      if (bytes > LIMIT.blob || total > LIMIT.record) return fail("EVIDENCE_TOO_LARGE","Selected evidence exceeds snapshot budget",413);
      db.prepare("INSERT OR IGNORE INTO milestone_objects(source,digest,content) VALUES(?,?,?)").run(source,ref.contentHash,content);
      ref.captured = true;
      if (!old) blob(db,source,ref); // Detect a damaged retained object before committing.
    }
    const body = JSON.stringify({notes:draft.notes,items:draft.items});
    db.prepare(`INSERT INTO milestones(source,id,title,engineering,version,status,created,updated,body)
      VALUES(?,?,?,?,?,'active',?,?,?) ON CONFLICT(source,id) DO UPDATE SET
      title=excluded.title,engineering=excluded.engineering,version=excluded.version,updated=excluded.updated,body=excluded.body`)
      .run(source,key,draft.title,draft.engineering,version+1,created,now,body);
  } else {
    if (!r) return fail("NOT_FOUND","Milestone not found",404);
    const target = followup && fetchRow(db,source,followup);
    if (reason === "transferred") {
      if (!target || followup === key || target.status !== "active")
        return fail("FOLLOWUP_REQUIRED","Select another active milestone in this project for transfer",409);
    }
    const b = JSON.parse(r.body) as RecordBody;
    if (reason === "completed" && b.items.some(i => i.state === "open"))
      return fail("OPEN_ITEMS","Resolve open work or close as cancelled/transferred",409);
    for (const item of b.items) {
      const ref = item.evidence; if (!ref) continue;
      if (ref.captured) blob(db,source,ref);
      if (reason === "completed" && ref.purpose === "acceptance" && (!ref.captured || live(engine,source,ref) === null))
        return fail("EVIDENCE_CHANGED","Required evidence is missing or changed; verify before completing",409);
    }
    if (reason === "transferred" && target) {
      const open = b.items.filter(i => i.state === "open");
      if (open.length) {
        const next = JSON.parse(target.body) as RecordBody;
        const ids = new Set(next.items.map(i => i.id));
        for (const item of open) {
          const copyId = "handoff-" + markdownHash(JSON.stringify([key,item.id])).slice(0,32);
          if (ids.has(copyId)) return fail("TRANSFER_CONFLICT","Successor already contains this transfer ID",409);
          next.items.push({...item,id:copyId,origin:item.origin ?? {milestoneId:key,itemId:item.id}});
          ids.add(copyId);
        }
        const json = JSON.stringify(next);
        let bytes = Buffer.byteLength(json);
        for (const i of next.items) if (i.evidence?.captured) bytes += Buffer.byteLength(blob(db,source,i.evidence) ?? "");
        if (next.items.length > LIMIT.items || bytes > LIMIT.record)
          return fail("TRANSFER_CAPACITY","Successor cannot contain all open work; select a different successor",409);
        // Same IMMEDIATE transaction as the close and receipt: either both
        // sides of the handoff exist, or the source remains active.
        db.prepare("UPDATE milestones SET body=?,version=version+1,updated=? WHERE source=? AND id=?")
          .run(json,now,source,target.id);
      }
    }
    db.prepare("UPDATE milestones SET status='closed', reason=?,followup=?,version=?,updated=?,closed=? WHERE source=? AND id=?")
      .run(reason!,followup,version+1,now,now,source,key);
  }
  const stored = fetchRow(db,source,key)!;
  // Replays return only a receipt, never an old body from outside the
  // caller's current/history view.
  const receipt = {sourceId:source,id:key,version:stored.version,status:stored.status,updatedAt:stored.updated,
    ...(stored.closed ? {closedAt:stored.closed,reason:stored.reason,...(stored.followup ? {followupId:stored.followup} : {})} : {})};
  db.prepare("INSERT INTO milestone_requests VALUES(?,?,?,?)").run(source,request,digest,JSON.stringify(receipt));
  return receipt;
}

// SQLite's default 0644 would broaden the readers of a captured 0600
// note inside a typical 0755 home. Create the DB before SQLite opens it;
// don't follow symlinks (including dangling ones) or trust a shared writer.
function ledgerPath(home: string, writing: boolean): string | undefined {
  const file = join(home, "milestones-v1.sqlite3");
  const unix = typeof process.geteuid === "function";
  const safe = () => fail("LEDGER_UNSAFE","Milestone storage must use a private file in an owner-controlled home",503);
  const parent = lstatSync(home);
  if (!parent.isDirectory() || (unix && (parent.uid !== process.geteuid!() || (parent.mode & 0o022) !== 0))) return safe();
  if (writing) {
    try { closeSync(openSync(file,"wx",0o600)); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  }
  const stat = lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || (unix && (stat.uid !== process.geteuid!() || (stat.mode & 0o077) !== 0))) return safe();
  return file;
}

/**
 * One local lifecycle contract shared by transports. Mutating callers use
 * withWorkspaceWrite around this call to coordinate application Markdown
 * writers with evidence verification; SQLite serializes the milestone
 * operations independently. This cannot lock arbitrary external editors.
 */
export function milestoneOperation(engine: WikiEngine, input: unknown): unknown {
  const d = object(input,"request"), op = choice(d.op, ["save","close","list","read","search"] as const, "milestone operation");
  const source = str(d.sourceId,"sourceId",512);
  if (!engine.sourceRefs.some(s => s.id === source)) return fail("UNKNOWN_SOURCE","Choose an exact loaded project ID",404);
  const write = op === "save" || op === "close";
  // The ledger is authoritative, not a search index or a part of a source
  // shard. Refresh/unload operations must never delete it.
  const file = ledgerPath(wikiHome(),write);
  if (file === undefined) return readOperation(engine,undefined,source,op,d);
  const db = new Database(file,{readonly:!write,timeout:3000});
  try {
    if (!write) {
      return db.transaction(() => {
        const initialized = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='milestones'").get();
        return readOperation(engine,initialized ? db : undefined,source,op,d);
      })();
    }
    db.pragma("synchronous=FULL");
    return db.transaction(() => {db.exec(schema); return writeOperation(engine,db,source,op,d);}).immediate();
  } finally {db.close();}
}
