import { randomUUID } from "node:crypto";
import { lstatSync, linkSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryState } from "./repository-state.js";
import { markdownHash } from "./parser.js";
import { checkpointHistory, taskPage, type CheckpointView, type TaskSummary } from "./checkpoints.js";
import { listKnowledgeAreas, readKnowledgeArea } from "./knowledge-area.js";
import {
  listSourceRefs, normalizeMarkdownRelPath, normalizeRelPath, pathMatchesPrefix,
  readSourceIndex, currentDocument, projectSource,
} from "./source-shard.js";
import type { FileEntry, SearchHit, SearchMode, SearchScope, SourceRef } from "./types.js";

export interface Citation {
  sourceId: string;
  path: string;
  startLine: number;
  endLine: number;
  contentHash: string;
}

export interface ContextOptions extends SearchScope {
  taskId?: string;
  taskOffset?: number;
  includeClosed?: boolean;
  projectOnly?: boolean;
  query?: string;
  mode?: SearchMode;
  /** Maximum combined length of returned prose in UTF-16 code units. */
  budget?: number;
  limit?: number;
}

export interface RememberInput {
  key: string;
  decision: string;
  citation: Citation;
  previousRevision?: string;
}

export interface ProjectContext {
  tasks?: TaskSummary[];
  nextTaskOffset?: number;
  checkpoint?: CheckpointView;
  sourceId: string;
  name: string;
  files: number;
  mode: SearchMode | "overview" | "task";
  semanticMatches: boolean;
  passages: {
    citation: Citation;
    kind: "keyword" | "semantic" | "overview";
    text: string;
    truncated: boolean;
    chunkIndex?: number;
  }[];
  decisions: {
    key: string;
    revision: string;
    citation: Citation;
    state: "unchanged" | "review" | "unavailable";
    decision?: string;
  }[];
  suggestedFiles: string[];
  refresh: string[];
  used: number;
  budget: number;
  truncated: boolean;
}

function validRange(start: number, end: number, length: number): boolean {
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start && end <= length;
}

/** Check only the results that will be shown, using one index read per source. */
export function verifySearchPage(hits: SearchHit[]) {
  const sources = new Map(listSourceRefs().map(source => [source.id, source]));
  const indexes = new Map<string, Record<string, FileEntry>>();
  const refresh: { sourceId: string; path: string }[] = [];
  const current = hits.filter(hit => {
    // Unsharded legacy results have no source identity to verify.
    if (!hit.sourceId) return true;
    const source = sources.get(hit.sourceId);
    if (!source) return false;
    if (!indexes.has(source.id)) indexes.set(source.id, readSourceIndex(source.id));
    const entry = indexes.get(source.id)?.[hit.relPath];
    if (entry?.contentHash && currentDocument(source, entry)?.hash === entry.contentHash) return true;
    refresh.push({ sourceId: source.id, path: hit.relPath });
    return false;
  });
  return { current, refresh };
}

const folder = (source: SourceRef) => `decisions/source-${source.id}/`;
const footer = /\n\n> Pwiki evidence (\S+) L(\d+)-L(\d+) ([a-f0-9]{64})\n?$/;

const decisionKey = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u;
function readRepositoryDecision(dir: string | undefined, key: string) {
  if (!dir) return undefined;
  const file = join(dir, key + ".md");
  const stat = lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) throw new Error("Invalid repository decision.");
  const content = readFileSync(file, "utf8");
  return { key, content, contentHash: markdownHash(content), updatedAt: stat.mtime.toISOString() };
}

export function rememberDecision({ key, decision, citation, previousRevision }: RememberInput) {
  const source = projectSource(citation.sourceId);
  if (source.id !== citation.sourceId) throw new Error("Use the source ID in the original citation.");
  if (!decisionKey.test(key)) throw new Error("Use a short key with letters, digits, hyphens or underscores.");
  if (!decision.trim() || decision.length > 2000) throw new Error("A decision must contain 1 to 2000 characters.");
  const { path, startLine, endLine, contentHash } = citation;
  if (normalizeMarkdownRelPath(path) !== path) throw new Error("Use the exact Markdown path in the citation.");
  const entry = readSourceIndex(source.id)[path];
  const doc = currentDocument(source, entry);
  if (!doc || doc.hash !== contentHash || entry.contentHash !== contentHash) {
    throw new Error("The citation is out of date or unavailable. Refresh the source and review the new passage.");
  }
  if (!validRange(startLine, endLine, doc.lines.length) || !doc.lines.slice(startLine - 1, endLine).join("").trim()) {
    throw new Error("Choose a non-empty line range from the source.");
  }
  const dir = repositoryState(source, ["decisions"]);
  const pathInRepository = ".pwiki/decisions/" + key + ".md";
  const body = decision.trim() + "\n\n> Pwiki evidence " + encodeURIComponent(path) +
    ` L${startLine}-L${endLine} ${contentHash}\n`;
  const existing = readRepositoryDecision(dir, key);
  if (existing?.content === body) return { key, path: pathInRepository, revision: existing.contentHash, saved: false };
  if (!existing && readKnowledgeArea(folder(source) + key)) {
    throw new Error("Old decision is read-only. Review and migrate it before writing this key.");
  }
  if (existing?.contentHash !== previousRevision) {
    throw new Error("Decision revision changed. Read the current decision before replacing it.");
  }
  const destination = dir ?? repositoryState(source, ["decisions"], true)!;
  const file = join(destination, key + ".md");
  const temp = join(destination, "." + randomUUID() + ".tmp");
  try {
    writeFileSync(temp, body, {flag: "wx", mode: 0o600, flush: true});
    if (!existing) linkSync(temp, file);
    else {
      if (readRepositoryDecision(destination, key)?.contentHash !== existing.contentHash)
        throw new Error("Decision revision changed. Read the current decision before replacing it.");
      renameSync(temp, file);
    }
  } finally { rmSync(temp, {force: true}); }
  return { key, path: pathInRepository, revision: markdownHash(body), saved: true };
}

export function assembleContext(source: SourceRef, options: ContextOptions, hits: SearchHit[]): ProjectContext {
  const { budget = 3000, limit = 5, pathPrefix } = options;
  if (!Number.isInteger(budget) || budget < 100 || budget > 24000) throw new Error("Budget must be 100–24000.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error("Limit must be 1–10.");
  if (pathPrefix) normalizeRelPath(pathPrefix);
  const entries = readSourceIndex(source.id);
  const files = Object.keys(entries).filter(path => pathMatchesPrefix(path, pathPrefix));
  const result: ProjectContext = {
    sourceId: source.id, name: source.name, files: files.length,
    mode: options.query ? options.mode ?? "hybrid" : "overview",
    semanticMatches: hits.some(hit => hit.semanticScore !== undefined),
    passages: [], decisions: [], suggestedFiles: [], refresh: [], used: 0, budget, truncated: false,
  };
  if (options.taskId !== undefined) {
    const page = checkpointHistory(source, options.taskId, 0, 1, budget);
    return { ...result, mode: "task", checkpoint: page.records[0], used: page.used, truncated: page.truncated };
  }
  if (!options.query && !pathPrefix && !options.projectOnly) {
    const page = taskPage(source, options.taskOffset ?? 0, limit, budget, options.includeClosed);
    result.tasks = page.tasks;
    result.nextTaskOffset = page.nextTaskOffset;
    result.used = page.used;
    result.truncated = page.nextTaskOffset !== undefined;
    // An ambiguous handoff must not preload unrelated file or decision bodies.
    if (page.tasks.length || options.taskOffset !== undefined) return result;
  }
  const snapshots = new Map<string, ReturnType<typeof currentDocument>>();
  function read(path: string) {
    if (!snapshots.has(path)) {
      const doc = currentDocument(source, entries[path]);
      snapshots.set(path, doc);
      if (!doc || doc.hash !== entries[path]?.contentHash) {
        if (result.refresh.length < 20) result.refresh.push(path);
        else result.truncated = true;
      }
    }
    return snapshots.get(path);
  }

  if (!options.query) {
    const priority = (path: string) => /(^|\/)(readme|index|overview)\.md$/i.test(path) ? 0 : 1;
    result.suggestedFiles = files.sort((a, b) => priority(a) - priority(b) || a.length - b.length || a.localeCompare(b)).slice(0, limit);
  }

  for (const hit of hits) {
    if (result.passages.length >= limit || result.used >= budget) { result.truncated = true; break; }
    const path = hit.relPath;
    if (hit.sourceId !== source.id || !pathMatchesPrefix(path, pathPrefix)) continue;
    const doc = read(path);
    if (!doc || doc.hash !== entries[path]?.contentHash) continue;
    for (const match of hit.matches ?? []) {
      const { kind, startLine, endLine } = match;
      if (kind === "summary" || !startLine || !endLine || !validRange(startLine, endLine, doc.lines.length)) continue;
      if (result.passages.some(p => p.citation.path === path && p.citation.startLine === startLine && p.citation.endLine === endLine)) continue;
      if (result.passages.length >= limit || result.used >= budget) { result.truncated = true; break; }
      const remaining = budget - result.used;
      const raw = doc.lines.slice(startLine - 1, endLine).join("\n");
      if (!raw.trim()) continue;
      // For a long keyword line the search preview is centered on the matched term.
      const visible = raw.length > remaining && kind === "keyword" ? match.excerpt : raw;
      const text = visible.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
      if (!text) continue;
      const truncated = text !== raw;
      result.truncated ||= truncated;
      result.used += text.length;
      result.passages.push({
        citation: { sourceId: source.id, path, startLine, endLine, contentHash: doc.hash },
        kind, text, truncated, chunkIndex: match.chunkIndex,
      });
    }
  }

  const prefix = folder(source);
  const decisionDir = repositoryState(source, ["decisions"]);
  const decisions = new Map<string, {key: string; updatedAt: string; read: () => {content: string; contentHash: string} | null | undefined}>();
  for (const area of listKnowledgeAreas(prefix.slice(0, -1))) {
    const key = area.id.slice(prefix.length);
    decisions.set(key, {key, updatedAt: area.updatedAt, read: () => readKnowledgeArea(area.id)});
  }
  for (const file of decisionDir ? readdirSync(decisionDir) : []) {
    if (!file.endsWith(".md")) continue;
    const key = file.slice(0, -3);
    if (!decisionKey.test(key)) continue;
    const stat = lstatSync(join(decisionDir!, file), {throwIfNoEntry: false});
    if (stat) decisions.set(key, {key, updatedAt: stat.mtime.toISOString(), read: () => readRepositoryDecision(decisionDir, key)});
  }
  const areas = [...decisions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
  const relevant = new Set(hits.map(hit => hit.relPath));
  for (const area of areas) {
    if (result.decisions.length >= limit) { result.truncated = true; break; }
    const note = area.read();
    const match = note?.content.match(footer);
    if (!note || !match) continue;
    let path: string;
    try {
      path = decodeURIComponent(match[1]);
      if (normalizeMarkdownRelPath(path) !== path) continue;
    } catch { continue; }
    if (!pathMatchesPrefix(path, pathPrefix) || (options.query && !relevant.has(path))) continue;
    const doc = read(path);
    const startLine = Number(match[2]), endLine = Number(match[3]), contentHash = match[4];
    const state = !doc ? "unavailable" : doc.hash === contentHash && validRange(startLine, endLine, doc.lines.length)
      ? "unchanged" : "review";
    const decision = state === "unchanged" ? note.content.slice(0, match.index) : undefined;
    if (decision && decision.length > budget - result.used) { result.truncated = true; continue; }
    result.used += decision?.length ?? 0;
    result.decisions.push({ key: area.key, state, revision: note.contentHash, decision,
      citation: { sourceId: source.id, path, startLine, endLine, contentHash } });
  }
  // A project without saved guidance can introduce itself through its own README.
  const first = result.suggestedFiles[0];
  if (first && !result.decisions.length && /(^|\/)(readme|index|overview)\.md$/i.test(first)) {
    const doc = read(first);
    if (doc && doc.hash === entries[first]?.contentHash) {
      const endLine = Math.min(12, doc.lines.length);
      const raw = doc.lines.slice(0, endLine).join("\n");
      const text = raw.slice(0, Math.min(800, budget)).replace(/[\uD800-\uDBFF]$/, "");
      if (text.trim()) {
        result.truncated = text.length < raw.length;
        result.used = text.length;
        result.passages.push({ kind: "overview", text, truncated: result.truncated,
          citation: { sourceId: source.id, path: first, startLine: 1, endLine, contentHash: doc.hash } });
      }
    }
  }
  return result;
}
