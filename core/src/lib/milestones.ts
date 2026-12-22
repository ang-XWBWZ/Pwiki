// Milestones own *claims and associations*, not the source Markdown. Closing
// one therefore cannot hide a document legitimately referenced by another.
import Database from "better-sqlite3";
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WikiEngine } from "../WikiEngine.js";
import { wikiHome } from "../config.js";
import { markdownHash } from "./parser.js";

export type MilestoneErrorCode = "INVALID_REQUEST" | "NOT_FOUND" | "UNKNOWN_SOURCE" | "VERSION_CONFLICT" | "ALREADY_CLOSED" | "REQUEST_ID_REUSED" | "OPEN_ITEMS" | "EVIDENCE_CHANGED" | "FOLLOWUP_REQUIRED" | "EVIDENCE_TOO_LARGE" | "SNAPSHOT_UNAVAILABLE" | "TRANSFER_CONFLICT" | "TRANSFER_CAPACITY" | "LEDGER_UNSAFE" | "LEDGER_MIGRATION_REQUIRED";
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
function summary(r: Head, sourceId: string) {
  return { sourceId, id: r.id, title: r.title, engineering: r.engineering, version: r.version,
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
function visibleItem(engine: WikiEngine, db: Db, r: Row, sourceId: string, item: Item, hydrate = true) {
  const ref = item.evidence;
  if (!ref) return { ...item };
  const {captured: _captured, ...identity} = ref;
  const past = r.status === "closed" || ref.purpose === "historical";
  const current = past ? null : live(engine, sourceId, ref);
  const state = !ref.captured ? "missing" : past ? "historical" : current !== null ? "verified" : "review";
  const content = hydrate && (past || state === "verified") ? blob(db, r.source, ref) : undefined;
  return { ...item, text: !past && state !== "verified" ? "" : item.text,
    evidence: { ...identity, state, ...(content === undefined ? {} : {content,contentKind:"source_snapshot" as const}) } };
}
function expose(engine: WikiEngine, db: Db, r: Row, sourceId: string, edit: boolean) {
  const b = JSON.parse(r.body) as RecordBody;
  return { ...summary(r, sourceId), notes: b.notes, items: b.items.map(i => {
    const item = visibleItem(engine, db, r, sourceId, i);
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
function readOperation(engine: WikiEngine, db: Db | undefined, source: string, storageKey: string, op: string, d: Dict): unknown {
  if (op === "read") {
    keys(d, ["op","sourceId","id","view","edit"]);
    const key = id(d.id);
    const view = d.view === undefined ? "current" : choice(d.view, ["current","history"], "view");
    if (d.edit !== undefined && (typeof d.edit !== "boolean" || (d.edit && view !== "current"))) fail("INVALID_REQUEST","Draft editing requires current view");
    const r = db && fetchRow(db, storageKey, key);
    if (!r || ((view === "current") !== (r.status === "active"))) return fail("NOT_FOUND", "Not found in selected scope", 404);
    return expose(engine, db!, r, source, d.edit === true);
  }
  keys(d, ["op","sourceId","view","engineering","ids","from","to","timeField","limit","offset",...(op === "search" ? ["q","allHistory"] : [])]);
  const scope = makeScope(d, source, op === "search");
  const limit = d.limit === undefined ? 50 : num(d.limit, "limit", 1, 100);
  const offset = d.offset === undefined ? 0 : num(d.offset, "offset", 0, 1_000_000);
  const results: unknown[] = [];
  if (op === "list" && db) {
    for (const row of queryRows(db, {...scope, sourceId:storageKey}, false, offset, limit+1)) results.push(summary(row as Head, source));
  }
  if (op === "search") {
    const query = str(d.q, "query", 500).trim().toLowerCase();
    let skipped = 0;
    if (db) outer: for (const row of queryRows(db, {...scope, sourceId:storageKey}, true, 0, -1)) {
      const r = row as Row, b = JSON.parse(r.body) as RecordBody;
      const add = (field: string, text: string, itemId?: string, itemState?: string, evidenceState?: string) => {
        const at = text.toLowerCase().indexOf(query); if (at < 0) return;
        if (skipped++ < offset) return;
        results.push({id:r.id, milestoneId:r.id, sourceId:source, version:r.version, title:r.title, status:r.status, field,
          ...(itemId === undefined ? {} : {itemId,itemState,...(evidenceState ? {evidenceState} : {})}), snippet:text.slice(Math.max(0,at-60),at+query.length+120)});
      };
      add("title",r.title); add("notes",b.notes);
      if (results.length > limit) break;
      for (const raw of b.items) {
        if (r.status === "active" && !raw.text.toLowerCase().includes(query)) continue;
        const item = visibleItem(engine, db, r, source, raw, r.status === "closed");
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

function writeOperation(engine: WikiEngine, db: Db, source: string, sourceId: string, op: "save" | "close", d: Dict) {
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
    return {...JSON.parse(previous.receipt), sourceId};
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
      const content = old ? blob(db,source,old) ?? null : live(engine,sourceId,ref);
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
      if (reason === "completed" && ref.purpose === "acceptance" && (!ref.captured || live(engine,sourceId,ref) === null))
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
  const receipt = {sourceId,id:key,version:stored.version,status:stored.status,updatedAt:stored.updated,
    ...(stored.closed ? {closedAt:stored.closed,reason:stored.reason,...(stored.followup ? {followupId:stored.followup} : {})} : {})};
  db.prepare("INSERT INTO milestone_requests VALUES(?,?,?,?)").run(source,request,digest,JSON.stringify(receipt));
  return receipt;
}

// The repository owns the ledger. Keep its internal key independent of the
// index-derived source ID so a different index home (or repository path) works.
const repositoryKey = "repository";
const ledgerName = "milestones-v2.sqlite3";
const legacyName = "milestones-v1.sqlite3";
const unix = typeof process.geteuid === "function";
const unsafe = () => fail("LEDGER_UNSAFE", "Milestones require an owner-controlled repository and a private ledger directory/file; never fall back to the index home for writes.", 503);

function safeDir(dir: string, privateDir: boolean) {
  const stat = lstatSync(dir, {throwIfNoEntry:false});
  if (!stat?.isDirectory() || (unix && (stat.uid !== process.geteuid!() || (stat.mode & (privateDir ? 0o077 : 0o022)) !== 0))) return unsafe();
}

function safeFile(file: string, create: boolean) {
  if (create) {
    try { closeSync(openSync(file,"wx",0o600)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  const stat = lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || (unix && (stat.uid !== process.geteuid!() || (stat.mode & 0o077) !== 0))) return unsafe();
  return file;
}

function repositoryDir(root: string, create: boolean) {
  safeDir(root, false);
  const dir = join(root, ".pwiki");
  if (!lstatSync(dir, {throwIfNoEntry:false})) {
    if (!create) return undefined;
    try { mkdirSync(dir, {mode:0o700}); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  safeDir(dir, true);
  return dir;
}

function openRepository(file: string, readonly: boolean) {
  // This store uses SQLite rollback journaling on a single local writer host.
  // Live filesystem sync or arbitrary database mutation is not a merge protocol.
  if (lstatSync(file+"-wal", {throwIfNoEntry:false}) || lstatSync(file+"-shm", {throwIfNoEntry:false})) return unsafe();
  safeFile(file+"-journal", false);
  const db = new Database(file, {readonly, fileMustExist:true, timeout:3000});
  try {
    db.pragma("trusted_schema=OFF");
    if (db.pragma("journal_mode", {simple:true}) !== "delete") return unsafe();
    if (!readonly) db.pragma("synchronous=FULL");
    return db;
  } catch (error) { db.close(); throw error; }
}

function hasTable(db: Db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='milestones'").get();
}
function openLegacy() {
  const home = wikiHome();
  safeDir(home, false);
  const file = safeFile(join(home, legacyName), false);
  if (!file) return undefined;
  const db = new Database(file, {readonly:true, fileMustExist:true, timeout:3000});
  db.pragma("trusted_schema=OFF");
  return db;
}
function sourceRef(engine: WikiEngine, sourceId: string) {
  return engine.sourceRefs.find(s => s.id === sourceId) ??
    fail("UNKNOWN_SOURCE","Choose an exact loaded source ID",404);
}

/** Report or copy one source's legacy ledger. Never remove old data or overwrite a
 * repository ledger. Applying intentionally stores historical evidence in the
 * selected repository; review who can read it before doing so. */
export function migrateMilestoneLedger(engine: WikiEngine, sourceId: string, apply = false) {
  const source = sourceRef(engine, sourceId);
  const dir = repositoryDir(source.path, false);
  if (dir && safeFile(join(dir,ledgerName),false)) return {sourceId, status:"repository_exists"};
  const legacy = openLegacy();
  if (!legacy) return {sourceId,status:"no_legacy_records"};
  try {
    return legacy.transaction(() => {
      if (!hasTable(legacy)) return {sourceId,status:"no_legacy_records"};
      const count = (table: string) => (legacy.prepare("SELECT count(*) AS n FROM "+table+" WHERE source=?").get(sourceId) as {n:number}).n;
      const counts = {milestones:count("milestones"),evidence:count("milestone_objects"),receipts:count("milestone_requests")};
      if (!counts.milestones) return {sourceId,status:"no_legacy_records"};
      if (!apply) return {sourceId,status:"preview",...counts};
      const dest = repositoryDir(source.path,true)!;
      const stage = join(dest, ".migrate-"+randomUUID()+".sqlite3");
      closeSync(openSync(stage,"wx",0o600));
      try {
        const db = openRepository(stage,false);
        try {
          db.transaction(() => {
            db.exec(schema);
            const copy = (table:string, columns:string[]) => {
              const fields = columns.join(",");
              const rows = legacy.prepare("SELECT "+fields+" FROM "+table+" WHERE source=?");
              const insert = db.prepare("INSERT INTO "+table+"(source,"+fields+") VALUES("+columns.map(()=>"?").concat("?").join(",")+")");
              for (const row of rows.iterate(sourceId) as Iterable<Dict>) insert.run(repositoryKey,...columns.map(k=>row[k]));
            };
            copy("milestones",["id","title","engineering","version","status","created","updated","closed","reason","followup","body"]);
            copy("milestone_objects",["digest","content"]);
            copy("milestone_requests",["request","digest","receipt"]);
          }).immediate();
        } finally { db.close(); }
        try { linkSync(stage,join(dest,ledgerName)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code==="EEXIST") return fail("VERSION_CONFLICT","Repository ledger already exists; no existing data was replaced.",409); throw error; }
        return {sourceId,status:"migrated",...counts};
      } finally { unlinkSync(stage); }
    })();
  } finally { legacy.close(); }
}

/** Shared lifecycle contract: repository ledger owns transactions; the home
 * workspace lock still coordinates callers with Markdown edits on that host. */
export function milestoneOperation(engine: WikiEngine, input: unknown): unknown {
  const d = object(input,"request"), op = choice(d.op, ["save","close","list","read","search"] as const, "milestone operation");
  const source = str(d.sourceId,"sourceId",512), ref = sourceRef(engine, source);
  const write = op === "save" || op === "close";
  let dir = repositoryDir(ref.path,false);
  let file = dir && safeFile(join(dir,ledgerName),false);
  if (!file) {
    const legacy = openLegacy();
    try {
      const retained = legacy && legacy.transaction(() => {
        if (!hasTable(legacy) || !legacy.prepare("SELECT 1 FROM milestones WHERE source=? LIMIT 1").get(source)) return undefined;
        if (write) return fail("LEDGER_MIGRATION_REQUIRED","Legacy milestones are read-only. Preview repository migration with pwiki milestone-migrate --source ID; do not create a separate ledger.",409);
        return {payload:readOperation(engine,legacy,source,source,op,d)};
      })();
      if (retained) return retained.payload;
    } finally { legacy?.close(); }
    if (!write) return readOperation(engine,undefined,source,repositoryKey,op,d);
    dir = repositoryDir(ref.path,true)!;
    file = safeFile(join(dir,ledgerName),true)!;
  }
  const db = openRepository(file,!write);
  try {
    if (!write) return db.transaction(() => readOperation(engine,hasTable(db) ? db : undefined,source,repositoryKey,op,d))();
    return db.transaction(() => {db.exec(schema); return writeOperation(engine,db,repositoryKey,source,op,d);}).immediate();
  } finally {db.close();}
}
