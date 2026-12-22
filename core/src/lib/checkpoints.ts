import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wikiHome } from "../config.js";
import { markdownHash } from "./parser.js";
import { currentDocument, projectSource, normalizeMarkdownRelPath, readSourceIndex } from "./source-shard.js";
import type { FileEntry, SourceRef } from "./types.js";
import { repositoryState } from "./repository-state.js";
import { withWorkspaceWrite } from "./workspace-write.js";

export const taskStatuses = ["active", "blocked", "paused", "pending", "completed", "cancelled", "retracted"] as const;
export type TaskStatus = typeof taskStatuses[number];
export interface FileReference {
  sourceId: string;
  path: string;
  contentHash?: string;
}

const fields = ["next", "pendingDecision", "unverified", "verified"] as const;
type Progress = Partial<Record<typeof fields[number], string>>;

export interface CheckpointInput extends Progress {
  taskId: string;
  id: string;
  previousId?: string;
  author: string;
  title: string;
  status?: TaskStatus;
  authorization: "user" | "policy";
  references?: FileReference[];
}
interface Snapshot extends CheckpointInput {
  sourceId: string;
  createdAt: string;
  status: TaskStatus;
  references: FileReference[];
}

export class CheckpointError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function invalid(message: string): never {
  throw new CheckpointError("INVALID_CHECKPOINT", message);
}

function key(value: string) {
  if (typeof value !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(value)) invalid("Use a short task or checkpoint ID.");
  return value;
}

// One Markdown file per immutable snapshot. Metadata and prose each have a
// single source of truth. Quoting keeps Markdown inside a field unambiguous.
function serialize(record: Snapshot): string {
  const { next, pendingDecision, unverified, verified, ...metadata } = record;
  const blocks = fields.filter(k => record[k]).map(k =>
    "## " + k + "\n\n> " + record[k]!.replaceAll("\n", "\n> "));
  return ["---\npwiki: " + JSON.stringify(metadata) + "\n---", ...blocks].join("\n\n") + "\n";
}

function legacyDirectory(source: SourceRef, taskId?: string) {
  let dir = wikiHome();
  const parts = [".checkpoints", source.id];
  if (taskId) parts.push(markdownHash(key(taskId)));
  for (const part of parts) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isDirectory()) invalid("Invalid checkpoint directory.");
  }
  return dir;
}

const repositoryIdentity = "repository";
function journalRoot(source: SourceRef, create = false) {
  return repositoryState(source, ["checkpoints"], create);
}
function directory(source: SourceRef, taskId: string, create = false) {
  const name = markdownHash(key(taskId));
  const portable = repositoryState(source, ["checkpoints", name]);
  const legacy = legacyDirectory(source, taskId);
  if (portable) return portable;
  if (!create) return legacy;
  if (legacy && journal(legacy).length) invalid("Old task history is read-only. Review and migrate it before writing this task.");
  return repositoryState(source, ["checkpoints", name], true);
}

function journal(dir: string) {
  return readdirSync(dir).filter(name => /^\d{12}-[a-f0-9]{64}\.md$/.test(name)).sort().reverse();
}

function read(dir: string, name: string, source: SourceRef): Snapshot {
  const file = join(dir, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) invalid("Checkpoint must be a regular file.");
  const raw = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const header = /^---\npwiki: ([^\n]+)\n---\n/.exec(raw);
  if (!header) invalid("Invalid checkpoint header.");
  const record: Snapshot = JSON.parse(header[1]);
  for (const match of raw.matchAll(/^## (next|pendingDecision|unverified|verified)\n\n(> [^\n]*(?:\n> [^\n]*)*)/gm)) {
    record[match[1] as keyof Progress] = match[2].replace(/^> /gm, "");
  }
  const portable = record.sourceId === repositoryIdentity;
  const expectedDir = portable ? repositoryState(source, ["checkpoints", markdownHash(key(record.taskId))]) :
    record.sourceId === source.id ? legacyDirectory(source, record.taskId) : undefined;
  if (expectedDir !== dir ||
      !name.endsWith("-" + markdownHash(key(record.id)) + ".md") ||
      !taskStatuses.includes(record.status) || !Array.isArray(record.references) ||
      typeof record.title !== "string" || record.title.length > 100 || typeof record.createdAt !== "string" ||
      serialize(record) !== raw) {
    invalid("Invalid or misplaced checkpoint. Check the Markdown backup.");
  }
  return portable ? { ...record, sourceId: source.id,
    references: record.references.map(ref => {
      if (ref.sourceId !== repositoryIdentity) invalid("Checkpoint reference belongs outside this repository.");
      return {...ref, sourceId: source.id};
    }) } : record;
}

function inspect(refs: FileReference[], source: SourceRef, entries: Record<string, FileEntry>) {
  return refs.map(ref => {
    if (ref.sourceId !== source.id || normalizeMarkdownRelPath(ref.path) !== ref.path) {
      invalid("References must belong to the selected source and use exact Markdown paths.");
    }
    const doc = currentDocument(source, entries[ref.path]);
    const state = !doc ? "unavailable" : !ref.contentHash ? "unverified" :
      doc.hash === ref.contentHash ? "unchanged" : "review";
    return { ...ref, state } as const;
  });
}

function snapshot(source: SourceRef, input: CheckpointInput, createdAt: string): Snapshot {
  const { taskId, id, previousId, author, title, status = "active", authorization } = input;
  if (!taskStatuses.includes(status) || !author.trim() || author.length > 80 || !title.trim() || title.length > 100) {
    invalid("Invalid checkpoint status, author or title.");
  }
  const references = (input.references ?? []).map(({ sourceId, path, contentHash }) => ({ sourceId, path, contentHash }));
  if (references.length > 8) invalid("Use up to eight file references.");
  const record: Snapshot = {
    sourceId: source.id, taskId: key(taskId), id: key(id), previousId: previousId === undefined ? undefined : key(previousId),
    author: author.trim(), createdAt, title: title.trim(), status, authorization, references,
  };
  for (const k of fields) {
    const value = input[k]?.trim().replace(/\r\n?/g, "\n");
    if (value && value.length > 2000) invalid("Each progress field must fit in 2000 characters.");
    if (value) record[k] = value;
  }
  if (status === "retracted") {
    if (!previousId || fields.some(k => record[k]) || references.length) invalid("Retraction only takes metadata and previousId.");
  } else if (!fields.some(k => record[k])) invalid("Include progress or a next step.");
  return record;
}

function portableRecord(record: Snapshot) {
  return {...record, sourceId: repositoryIdentity,
    references: record.references.map(ref => ({...ref, sourceId: repositoryIdentity}))};
}

export async function appendCheckpoint(selector: string | undefined, input: CheckpointInput) {
  if (input.authorization !== "user" && !(input.authorization === "policy" && process.env.PWIKI_AUTO_CHECKPOINT === "1")) {
    throw new CheckpointError("NOT_AUTHORIZED", "Request approval or enable an authorized host policy.");
  }
  return withWorkspaceWrite(() => {
    const source = projectSource(selector);
    const record = snapshot(source, input, new Date().toISOString());
    const dir = directory(source, record.taskId, true)!;
    const names = journal(dir);
    const suffix = "-" + markdownHash(record.id) + ".md";
    const existing = names.find(name => name.endsWith(suffix));
    const receipt = { sourceId: source.id, taskId: record.taskId, id: record.id };
    // Retry lookup precedes checking the head or the referenced files: either
    // may have advanced since a successful write whose response was lost.
    if (existing) {
      const prior = read(dir, existing, source);
      if (serialize({ ...record, createdAt: prior.createdAt }) !== serialize(prior)) {
        throw new CheckpointError("CHECKPOINT_CONFLICT", "ID already used for different content.");
      }
      return { ...receipt, createdAt: prior.createdAt, saved: false };
    }
    const head = names.length ? read(dir, names[0], source) : undefined;
    if (head?.id !== record.previousId) {
      throw new CheckpointError("CHECKPOINT_CONFLICT", "Read the current task before replacing its snapshot.");
    }
    const refs = inspect(record.references, source, readSourceIndex(source.id));
    if (refs.some(r => r.state === "review" || r.state === "unavailable")) {
      throw new CheckpointError("STALE_REFERENCE", "Reopen the referenced files and review the new versions.");
    }
    const sequence = names.length ? Number(names[0].slice(0, 12)) + 1 : 1;
    const name = String(sequence).padStart(12, "0") + suffix;
    const temp = join(dir, "." + randomUUID() + ".tmp");
    try {
      writeFileSync(temp, serialize(portableRecord(record)), { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, join(dir, name));
    } finally {
      rmSync(temp, { force: true });
    }
    return { ...receipt, createdAt: read(dir, name, source).createdAt, saved: true };
  });
}

export interface TaskSummary {
  taskId: string;
  title: string;
  status: TaskStatus;
  updatedAt: string;
}

export function taskPage(source: SourceRef, offset: number, limit: number, budget: number, includeClosed = false) {
  if (!Number.isSafeInteger(offset) || offset < 0) invalid("Invalid task offset.");
  const all: TaskSummary[] = [];
  const visited = new Set<string>();
  for (const root of [journalRoot(source), legacyDirectory(source)]) {
    for (const item of root ? readdirSync(root, { withFileTypes: true }) : []) {
      if (!item.isDirectory() || !/^[a-f0-9]{64}$/.test(item.name)) continue;
      const dir = join(root!, item.name);
      const [latest] = journal(dir);
      if (!latest || visited.has(item.name)) continue;
      visited.add(item.name);
      const { taskId, title, status, createdAt } = read(dir, latest, source);
      if (!includeClosed && ["completed", "cancelled", "retracted"].includes(status)) continue;
      all.push({ taskId, title, status, updatedAt: createdAt });
    }
  }
  all.sort((a, b) => taskStatuses.indexOf(a.status) - taskStatuses.indexOf(b.status) ||
    b.updatedAt.localeCompare(a.updatedAt) || a.taskId.localeCompare(b.taskId));
  const tasks: TaskSummary[] = [];
  let used = 0;
  for (const task of all.slice(offset, offset + limit)) {
    if (task.title.length + used > budget) break;
    tasks.push(task);
    used += task.title.length;
  }
  const end = offset + tasks.length;
  return { tasks, used, nextTaskOffset: end < all.length ? end : undefined };
}

type EvidenceState = "unchanged" | "unverified" | "review" | "unavailable";
export interface CheckpointView extends Snapshot {
  state: EvidenceState;
  origin: "file" | "session";
  references: (FileReference & { state: EvidenceState })[];
}

function present(record: Snapshot, source: SourceRef, entries: Record<string, FileEntry>, budget: number) {
  const references = inspect(record.references, source, entries);
  const state = references.some(r => r.state === "unavailable") ? "unavailable" :
    references.some(r => r.state === "review") ? "review" :
    !references.length || references.some(r => r.state === "unverified") ? "unverified" : "unchanged";
  const checkpoint: CheckpointView = { ...record, references, state, origin: references.length ? "file" : "session" };
  let used = 0, truncated = false;
  for (const k of fields) {
    const value = record[k];
    if (!value) continue;
    if (state === "review" || state === "unavailable") {
      delete checkpoint[k];
    } else if (value.length > budget - used) {
      delete checkpoint[k];
      truncated = true;
    } else {
      used += value.length;
    }
  }
  return { checkpoint, used, truncated };
}

export function checkpointHistory(source: SourceRef, taskId: string, offset: number, limit: number, budget: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 10 ||
      !Number.isInteger(budget) || budget < 100 || budget > 24000) invalid("Invalid history page or budget.");
  const dir = directory(source, key(taskId));
  const names = dir ? journal(dir) : [];
  if (!names.length) throw new CheckpointError("TASK_NOT_FOUND", "Unknown task in this source.");
  const entries = readSourceIndex(source.id);
  const records: CheckpointView[] = [];
  let used = 0, truncated = false;
  for (const name of names.slice(offset, offset + limit)) {
    const view = present(read(dir!, name, source), source, entries, budget - used);
    if (view.truncated && records.length) break;
    records.push(view.checkpoint);
    used += view.used;
    truncated ||= view.truncated;
  }
  const end = offset + records.length;
  return { sourceId: source.id, taskId, records, offset, total: names.length, used, budget, truncated,
    nextOffset: end < names.length ? end : undefined };
}
