import { readFileSync, realpathSync } from "node:fs";
import { relative } from "node:path";
import { markdownHash } from "./parser.js";
import { listKnowledgeAreas, readKnowledgeArea, writeKnowledgeArea } from "./knowledge-area.js";
import {
  listSourceRefs, normalizeMarkdownRelPath, normalizeRelPath, pathMatchesPrefix,
  readSourceIndex, resolveSourceRef, resolveWithinSource,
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
  query?: string;
  mode?: SearchMode;
  /** Maximum combined length of excerpts and decisions in UTF-16 code units. */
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
  sourceId: string;
  name: string;
  files: number;
  mode: SearchMode | "overview";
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

/** Project operations never silently aggregate or choose between sources. */
export function projectSource(selector?: string): SourceRef {
  const sources = listSourceRefs();
  if (!sources.length) throw new Error("Load a Markdown directory first.");
  if (selector === undefined && sources.length === 1) return sources[0];
  const source = selector?.trim() && resolveSourceRef(selector.trim());
  if (!source) throw new Error("Choose one loaded source by its exact source ID.");
  return source;
}

// Validate the physical file again. The index and process cache may predate an external edit.
export function currentDocument(source: SourceRef, entry?: FileEntry) {
  if (!entry || entry.sourceDir !== source.path) return null;
  try {
    const root = realpathSync(source.path);
    const file = realpathSync(resolveWithinSource(root, entry.relPath));
    if (relative(root, file).replace(/\\/g, "/") !== entry.relPath) return null;
    const text = readFileSync(file, "utf8");
    return { text, hash: markdownHash(text), lines: text.split(/\r?\n/) };
  } catch {
    return null;
  }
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

export function rememberDecision({ key, decision, citation, previousRevision }: RememberInput) {
  const source = projectSource(citation.sourceId);
  if (source.id !== citation.sourceId) throw new Error("Use the source ID in the original citation.");
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(key)) throw new Error("Use a short key with letters, digits, hyphens or underscores.");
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
  const id = folder(source) + key;
  const body = decision.trim() + "\n\n> Pwiki evidence " + encodeURIComponent(path) +
    ` L${startLine}-L${endLine} ${contentHash}\n`;
  const existing = readKnowledgeArea(id);
  if (existing?.content === body) return { key, areaId: id, revision: existing.contentHash, saved: false };
  if (existing?.contentHash !== previousRevision) {
    throw new Error("Decision revision changed. Read the existing area before replacing it.");
  }
  const saved = writeKnowledgeArea(id, body);
  return { key, areaId: id, revision: saved.contentHash, saved: true };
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
  const areas = listKnowledgeAreas(prefix.slice(0, -1)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const relevant = new Set(hits.map(hit => hit.relPath));
  for (const area of areas) {
    if (result.decisions.length >= limit) { result.truncated = true; break; }
    const note = readKnowledgeArea(area.id);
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
    result.decisions.push({ key: area.id.slice(prefix.length), state, revision: note.contentHash, decision,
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
