// search.ts — 关键词搜索 (BM25)
//
// BM25 模式下:
//   正文 = BM25 评分 × 10 缩放
//   title/path/tags = token 命中额外加分（不参与 BM25 公式）
//   降级: bm25_stats.json 不存在时，fallback 到旧算法

import { getIndex, readBm25Stats } from "./store-index.js";
import { getContent } from "./content-cache.js";
import { tokenize } from "./tokenizer.js";
import { bm25Score, getDocTokens, readBm25QueryIndex, searchBm25Index } from "./bm25.js";
import type { Bm25Stats } from "./bm25.js";
import {
  listSourceRefs,
  pathMatchesPrefix,
  readSourceIndex,
  sourceIndexExists,
} from "./source-shard.js";
import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type {
  FileEntry,
  KeywordEvidence,
  SearchHit,
  SearchCandidate,
  SearchMatchEvidence,
  SearchShardScope,
} from "./types.js";

/** BM25 得分缩放因子（使分值落在和旧算法相近的范围） */
const BM25_SCALE = 10;

/** 字段 boost 权重 */
const TITLE_WEIGHT = 10;
const PATH_WEIGHT = 5;
const TAG_WEIGHT = 3;

/** 上下文摘取最大行长度 */
const MAX_LINE_LEN = 100;

/** Match previews to the terms that actually scored the document. Count each
 * term once per three-line window. Prefer a stronger center, then source order. */
function indexedSnippet(content: string, evidence: KeywordEvidence): SearchMatchEvidence | undefined {
  const terms = evidence.matchedTerms;
  if (!terms.length) return undefined;
  const lines = content.split("\n");
  const lineTerms = (i: number) => {
    const text = lines[i]?.toLowerCase();
    return new Set(text ? terms.filter(t => text.includes(t.term)) : []);
  };
  let before = lineTerms(-1), center = lineTerms(0);
  let best = -1, bestWeight = -1, bestCenter = -1;
  for (let i = 0; i < lines.length; i++) {
    if (center.size === terms.length) { best = i; break; }
    const after = lineTerms(i + 1);
    if (center.size) {
      let weight = 0, strength = 0;
      for (const term of terms) {
        if (center.has(term)) strength += term.contribution;
        if (center.has(term) || before.has(term) || after.has(term)) weight += term.contribution;
      }
      if (weight > bestWeight || (weight === bestWeight && strength > bestCenter)) {
        best = i;
        bestWeight = weight;
        bestCenter = strength;
      }
    }
    before = center;
    center = after;
  }
  if (best < 0) return undefined;
  // The identifier may be at the end of a long paragraph or table row.
  const text = lines[best].trim();
  if (text.length > MAX_LINE_LEN) {
    const lower = text.toLowerCase();
    const term = terms.find(t => lower.includes(t.term));
    if (term && lower.indexOf(term.term) + term.term.length > MAX_LINE_LEN) {
      const start = Math.max(0, lower.indexOf(term.term) - Math.max(0, Math.floor((MAX_LINE_LEN - 1 - term.term.length) / 2)));
      lines[best] = "…" + text.slice(start);
    }
  }
  return keywordEvidenceAt(lines, best);
}

/** Build the three-line keyword preview around one matching line. */
function bm25Snippet(content: string, queryTokens: string[], maxLen = MAX_LINE_LEN): SearchMatchEvidence | undefined {
  const lines = content.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const lineLower = lines[lineIndex].toLowerCase();
    if (!queryTokens.some(token => lineLower.includes(token))) continue;
    return keywordEvidenceAt(lines, lineIndex, maxLen);
  }
  return undefined;
}

function keywordEvidenceAt(lines: string[], matchIndex: number, maxLen = MAX_LINE_LEN): SearchMatchEvidence {
  const startIndex = Math.max(0, matchIndex - 1);
  const endIndex = Math.min(lines.length - 1, matchIndex + 1);
  const excerpt = lines.slice(startIndex, endIndex + 1).map((line, offset) => {
    const lineNumber = startIndex + offset + 1;
    return `L${lineNumber}: ${line.trim().slice(0, maxLen)}`;
  }).join("\n");
  return {
    kind: "keyword",
    excerpt,
    startLine: startIndex + 1,
    endLine: endIndex + 1,
    matchLine: matchIndex + 1,
  };
}

/** 获取文档内容（缓存优先，磁盘 fallback） */
function getDocContent(entry: FileEntry): string | null {
  const content = getContent(entry.relPath, entry.sourceDir, entry.contentHash);
  if (content !== undefined) return content;
  const fullPath = resolve(entry.sourceDir, entry.relPath);
  if (!existsSync(fullPath)) return null;
  try { return readFileSync(fullPath, "utf-8"); } catch { return null; }
}

/** Read one indexed semantic chunk using the same source line range as its locator. */
export function getChunkContent(entry: FileEntry, startLine?: number, endLine?: number): string {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine! < 1 || endLine! < startLine!) return "";
  const content = getDocContent(entry);
  if (content === null) return "";
  const lines = content.split("\n");
  if (startLine! > lines.length) return "";
  return lines.slice(startLine! - 1, Math.min(endLine!, lines.length)).join("\n").trim();
}

/**
 * BM25 关键词搜索
 */
export function keywordSearch(query: string, scope?: SearchShardScope): SearchHit[] {
  if (!scope) {
    const shards = listSourceRefs().filter(source => sourceIndexExists(source.id));
    if (shards.length > 0) {
      return shards
        .flatMap(source => keywordSearch(query, { sourceId: source.id }))
        .sort((a, b) => b.score - a.score);
    }
  }
  const entries = scope ? readSourceIndex(scope.sourceId) : getIndex();
  const index = readBm25QueryIndex(query, scope?.sourceId);
  if (index) return keywordSearchIndex(query, index, entries, scope);
  if (scope) return keywordSearchLegacy(query, entries, scope);
  const stats = readBm25Stats();
  return stats
    ? keywordSearchBm25(query, stats, entries)
    : keywordSearchLegacy(query, entries);
}

/** 倒排索引模式搜索 */
function keywordSearchIndex(
  query: string,
  index: import("./bm25.js").Bm25Index,
  entries: Record<string, FileEntry>,
  scope?: SearchShardScope,
): SearchHit[] {
  const raw = searchBm25Index(
    query,
    index,
    200,
    scope ? (relPath) => pathMatchesPrefix(relPath, scope.pathPrefix) : undefined,
  );
  return raw.map(r => {
    const entry = entries[r.relPath];
    if (!entry) return null;
    const rawContent = getDocContent(entry);
    const evidence = rawContent === null ? undefined : indexedSnippet(rawContent, r.keywordEvidence);
    return {
      sourceId: scope?.sourceId,
      relPath: r.relPath, sourceDir: entry.sourceDir,
      title: entry.title, tags: entry.tags,
      snippet: evidence?.excerpt ?? "", matches: evidence ? [evidence] : [], score: r.score,
      keywordEvidence: r.keywordEvidence,
    };
  }).filter(Boolean) as SearchHit[];
}

/**
 * BM25 模式搜索
 */
function keywordSearchBm25(
  query: string,
  stats: Bm25Stats,
  entries: Record<string, FileEntry>,
): SearchHit[] {
  const queryTokens = tokenize(query);
  const hits: SearchHit[] = [];

  for (const [relPath, entry] of Object.entries(entries)) {
    let score = 0;

    // 字段 boost：改用 token 匹配
    const titleLower = entry.title.toLowerCase();
    const tagsLower = entry.tags.map(t => t.toLowerCase());
    for (const tok of queryTokens) {
      if (titleLower.includes(tok)) score += TITLE_WEIGHT;
      if (relPath.toLowerCase().includes(tok)) score += PATH_WEIGHT / queryTokens.length;
      if (tagsLower.some(t => t.includes(tok))) score += TAG_WEIGHT;
    }

    const docTokens = getDocTokens(entry);
    if (docTokens) score += bm25Score(queryTokens, docTokens, stats) * BM25_SCALE;
    if (score <= 0) continue;

    const rawContent = getDocContent(entry);
    const evidence = rawContent === null ? undefined : bm25Snippet(rawContent, queryTokens);
    hits.push({
      relPath: entry.relPath, sourceDir: entry.sourceDir,
      title: entry.title, tags: entry.tags,
      snippet: evidence?.excerpt ?? "", matches: evidence ? [evidence] : [],
      score: Math.round(score),
    });
  }

  return hits.sort((a, b) => b.score - a.score);
}

/**
 * 旧版降级搜索（bm25_stats.json 不存在时使用）
 */
function keywordSearchLegacy(
  query: string,
  entries: Record<string, FileEntry>,
  scope?: SearchShardScope,
): SearchHit[] {
  const q = query.toLowerCase();
  const hits: SearchHit[] = [];

  for (const [relPath, entry] of Object.entries(entries)) {
    if (scope && !pathMatchesPrefix(relPath, scope.pathPrefix)) continue;
    let score = 0;
    let evidence: SearchMatchEvidence | undefined;

    if (entry.title.toLowerCase().includes(q)) score += 10;
    if (relPath.toLowerCase().includes(q)) score += 5;
    if (entry.tags.some(t => t.toLowerCase().includes(q))) score += 3;

    const content = getDocContent(entry);
    if (content) {
      const lower = content.toLowerCase();
      let count = 0, p = lower.indexOf(q);
      while (p >= 0 && count < 5) {
        count++;
        if (count === 1) {
          score += 1;
          evidence = legacyContext(content, query);
        }
        p = lower.indexOf(q, p + 1);
      }
      score += Math.min(count - 1, 9);
    }

    if (score > 0) {
      hits.push({
        sourceId: scope?.sourceId,
        relPath: entry.relPath, sourceDir: entry.sourceDir,
        title: entry.title, tags: entry.tags,
        snippet: evidence?.excerpt ?? "", matches: evidence ? [evidence] : [], score,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score);
}

function legacyContext(content: string, query: string, maxLen = 100): SearchMatchEvidence | undefined {
  const pos = content.toLowerCase().indexOf(query.toLowerCase());
  if (pos < 0) return undefined;
  const lineIndex = content.slice(0, pos).split("\n").length - 1;
  return keywordEvidenceAt(content.split("\n"), lineIndex, maxLen);
}

export const search = keywordSearch;

// ═══════════════ 候选层（供 hybrid 融合，不经展示阈值过滤） ═══════════════

interface CandidateOptions {
  topK?: number;
}

/**
 * 关键词候选（原始 BM25 结果，无阈值裁剪）
 * 供 hybridCandidates 使用
 */
export function keywordCandidates(
  query: string,
  opts: CandidateOptions = {},
  scope?: SearchShardScope,
): SearchCandidate[] {
  if (!scope) {
    const shards = listSourceRefs().filter(source => sourceIndexExists(source.id));
    if (shards.length > 0) {
      const candidates = shards
        .flatMap(source => keywordCandidates(query, opts, { sourceId: source.id }))
        .sort((a, b) => b.score - a.score);
      return opts.topK ? candidates.slice(0, opts.topK) : candidates;
    }
  }
  const entries = scope ? readSourceIndex(scope.sourceId) : getIndex();
  const index = readBm25QueryIndex(query, scope?.sourceId);
  if (index) {
    const raw = searchBm25Index(
      query,
      index,
      opts.topK ?? 200,
      scope ? (relPath) => pathMatchesPrefix(relPath, scope.pathPrefix) : undefined,
    );
    return raw
      .filter(r => entries[r.relPath] !== undefined) // 过滤 stale BM25 候选
      .map(r => {
        const entry = entries[r.relPath]!;
        const content = getDocContent(entry);
        const evidence = content === null ? undefined : indexedSnippet(content, r.keywordEvidence);
        return {
          sourceId: scope?.sourceId,
          relPath: r.relPath,
          title: entry.title,
          score: r.score,
          source: "keyword" as const,
          keywordEvidence: r.keywordEvidence,
          snippet: evidence?.excerpt ?? "",
          matches: evidence ? [evidence] : [],
        };
      });
  }
  if (scope) {
    const candidates = keywordSearchLegacy(query, entries, scope).map((hit) => ({
      sourceId: scope.sourceId,
      relPath: hit.relPath,
      title: hit.title,
      score: hit.score,
      source: "keyword" as const,
      snippet: hit.snippet,
      matches: hit.matches,
    }));
    return opts.topK ? candidates.slice(0, opts.topK) : candidates;
  }
  const stats = readBm25Stats();
  if (!stats) return [];

  // fallback: 旧版 BM25 扫描
  const queryTokens = tokenize(query);
  const candidates: SearchCandidate[] = [];

  for (const [relPath, entry] of Object.entries(entries)) {
    let score = 0;
    const titleLower = entry.title.toLowerCase();
    const tagsLower = entry.tags.map(t => t.toLowerCase());

    for (const tok of queryTokens) {
      if (titleLower.includes(tok)) score += TITLE_WEIGHT;
      if (relPath.toLowerCase().includes(tok)) score += PATH_WEIGHT / queryTokens.length;
      if (tagsLower.some(t => t.includes(tok))) score += TAG_WEIGHT;
    }

    const docTokens = getDocTokens(entry);
    if (docTokens) {
      score += bm25Score(queryTokens, docTokens, stats) * BM25_SCALE;
    }

    if (score <= 0) continue;

    const content = getDocContent(entry);
    const evidence = content === null ? undefined : bm25Snippet(content, queryTokens);
    candidates.push({
      relPath, title: entry.title, score: Math.round(score), source: "keyword",
      snippet: evidence?.excerpt ?? "",
      matches: evidence ? [evidence] : [],
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return opts.topK ? candidates.slice(0, opts.topK) : candidates;
}
