// WikiEngine.ts — 协调层 (v1.0)
//
// 唯一对外 API。组装所有 lib 模块，提供 chained + async 的编程接口。
// CLI / MCP / 库用户均通过此类交互。

import { resolve, join, dirname, basename } from "node:path";
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { initWikiConfig, setWikiHome, wikiHome, configFile } from "./config.js";
import * as cfg from "./lib/store-config.js";
import * as idx from "./lib/store-index.js";
import * as vec from "./lib/store-vectors.js";
import * as emb from "./lib/embedder.js";
import { loadSemanticRuntime } from "./lib/semantic-runtime.js";
import * as cache from "./lib/content-cache.js";
import { BgeReranker, type Reranker } from "./lib/reranker.js";
import { getRerankerConfig, validateRerankerConfig } from "./lib/reranker-config.js";
import { keywordSearch } from "./lib/search.js";
import { semanticSearch, hybridSearch } from "./lib/semantic-search.js";
import {
  bm25StatsFromIndex,
  applyBm25Changes,
  buildBm25Index,
  closeBm25Databases,
  hasBm25Index,
  readBm25Index,
  removeDocFromIndex,
  upsertBm25Document,
  writeBm25Index,
} from "./lib/bm25.js";
import { writeBm25Stats } from "./lib/store-index.js";
import { compareEntries, scanDir } from "./lib/indexer-scan.js";
import { generateEmbeddings as doGenerateEmbeddings } from "./lib/indexer-embed.js";
import { getRawChunks, storeCompiledChunks, storeFileLLMVector } from "./lib/indexer-compile.js";
import {
  getManifest,
  getFileState,
  getManifestStats,
  computeMD5,
  isCompilationStale,
  markFileContentChanged,
  reconcileManifest,
  removeFileState,
} from "./lib/file-manifest.js";
import { CoalescingBackgroundQueue } from "./lib/background-queue.js";
import type { BackgroundQueueStatus } from "./lib/background-queue.js";
import { frontmatterBounds, markdownHash, parseFileEntry } from "./lib/parser.js";
import {
  currentDocument,
  projectSource,
  listSourceRefs,
  normalizeRelPath,
  pathMatchesPrefix,
  readSourceIndex,
  removeSourceEntry,
  removeSourceShard,
  resolveSourceRef,
  resolveWithinSource,
  normalizeMarkdownRelPath,
  sourceIndexExists,
  sourceRefForPath,
  upsertSourceEntries,
  writeSourceIndex,
} from "./lib/source-shard.js";
import {
  COMPILE_SYSTEM_PROMPT, buildCompilePrompt, parseCompiledResult,
  FILE_LLM_SYSTEM_PROMPT, buildFileLLMPrompt, parseFileLLMResult,
} from "./lib/semantic-compiler.js";
import { findModel, getCurrentModel, selectModel, getModels, registerLocalModel } from "./lib/model-registry.js";
import type { ModelInfo, RegisterLocalModelInput } from "./lib/model-registry.js";
import {
  listKnowledgeAreas,
  readKnowledgeArea,
  writeKnowledgeArea,
} from "./lib/knowledge-area.js";
import type { KnowledgeAreaFile, KnowledgeAreaSummary } from "./lib/knowledge-area.js";
import { assembleContext, rememberDecision } from "./lib/project-context.js";
import { appendCheckpoint, checkpointHistory, type CheckpointInput } from "./lib/checkpoints.js";
import { withWorkspaceWrite } from "./lib/workspace-write.js";
import type { ContextOptions, RememberInput } from "./lib/project-context.js";
import type {
  SearchMode,
  SearchHit,
  SearchScope,
  SearchShardScope,
  SourceRef,
  FileEntry,
  FileLLMData,
  WikiStatus,
  ChunkReadResult,
  ChunkContextResult,
} from "./lib/types.js";

export interface EngineConfig {
  /** Hosts with a protocol-only output stream can route optional diagnostics. */
  onWarning?: (message: string) => void;
  basePath?: string;
  modelId?: string;
  /** MCP/daemon 场景启用；一次性 CLI 默认仍等待向量完成。 */
  backgroundEmbeddings?: boolean;
  /** 可选注入，供替换精排实现和测试使用；仍受 reranker.enabled 控制。 */
  reranker?: Reranker;
}

type VectorMaintenanceTask =
  | { kind: "embed"; source: SourceRef; relPath: string }
  | { kind: "remove"; source: SourceRef; relPath: string };

// currentDocument accepts canonical source paths only; don't create or move entries
// through directory aliases that could never be safely read back.
function entryDestination(root: string, normalized: string): string {
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw new Error("Use a physical repository root.");
  const target = resolveWithinSource(root, normalized);
  let parent = root;
  for (const part of normalized.split("/").slice(0, -1)) {
    parent = join(parent, part);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error("Entry parent must be a directory, not a file or link");
  }
  return target;
}

function withoutNativeError<T extends {lastError?: string}>(status: T, message: string): T {
  return status.lastError ? {...status, lastError: message} : status;
}

export class WikiEngine {
  private readonly warn: (message: string) => void;
  private readonly useBackgroundEmbeddings: boolean;
  private readonly vectorQueue: CoalescingBackgroundQueue<VectorMaintenanceTask>;
  private reranker: Reranker | null;
  private readonly injectedReranker: boolean;
  private rerankerConfigKey = "";

  constructor(config: EngineConfig = {}) {
    this.warn = config.onWarning ?? (message => console.error(message));
    initWikiConfig({ basePath: config.basePath });
    if (config.modelId) selectModel(config.modelId);
    this.useBackgroundEmbeddings = config.backgroundEmbeddings ?? false;
    this.reranker = config.reranker ?? null;
    this.injectedReranker = config.reranker !== undefined;
    this.vectorQueue = new CoalescingBackgroundQueue(
      async (task) => this.runVectorMaintenance(task),
    );
  }

  // ═══════════════ Sources ═══════════════

  get sources(): string[] { return cfg.getSources(); }
  get sourceRefs(): SourceRef[] { return listSourceRefs(); }

  // ═══════════════ Knowledge areas ═══════════════

  /** List dedicated area files; these files are not indexed as wiki sources. */
  listKnowledgeAreas(): KnowledgeAreaSummary[] {
    return listKnowledgeAreas();
  }

  /** Read one dedicated area file by its logical ID, without starting a query loop. */
  readKnowledgeArea(areaId: string): KnowledgeAreaFile | null {
    return readKnowledgeArea(areaId);
  }

  /** Create or replace one dedicated area file, without touching search indexes. */
  writeKnowledgeArea(areaId: string, content: string): KnowledgeAreaFile {
    return writeKnowledgeArea(areaId, content);
  }

  /** List indexed Markdown entries inside one source-relative prefix. */
  listFiles(sourceSelector: string, pathPrefix = ""): FileEntry[] {
    const source = resolveSourceRef(sourceSelector);
    if (!source) return [];
    const normalizedPrefix = pathPrefix ? normalizeRelPath(pathPrefix).replace(/\/$/, "") : "";
    return Object.values(readSourceIndex(source.id))
      .filter((entry) => !normalizedPrefix || pathMatchesPrefix(entry.relPath, normalizedPrefix))
      .sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  addSource(absPath: string): boolean {
    const absolute = resolve(absPath);
    try {
      if (!existsSync(absolute) || !statSync(absolute).isDirectory()) return false;
    } catch {
      return false;
    }
    return cfg.addSource(absolute);
  }

  removeSource(target: string): string | null {
    const source = resolveSourceRef(target);
    if (source) this.vectorQueue.cancelPrefix(`${source.id}\0`);
    const oldEntries = source ? Object.values(readSourceIndex(source.id)) : [];
    const removed = cfg.removeSource(source?.path ?? target);
    if (removed) {
      // source shard 自带 BM25/vector/manifest；批量删除，避免逐文件重复全库重建。
      idx.removeEntriesBySource(removed);
      for (const entry of oldEntries) cache.removeContent(entry.relPath, removed);
      cache.clearSource(removed);
      closeBm25Databases((source ?? sourceRefForPath(removed)).id);
      removeSourceShard((source ?? sourceRefForPath(removed)).id);
    }
    return removed;
  }

  /** Compare disk to the indexed snapshot without touching the cache or any store. */
  async checkChanges(selector?: string) {
    const source = projectSource(selector);
    const entries = await this.scan(source, false);
    return compareEntries(source.id, entries, readSourceIndex(source.id)).report;
  }

  private async scan(source: SourceRef, cacheContent: boolean) {
    const home = wikiHome();
    const entries = await scanDir(source.path, source.path === home ? join(home, "areas") : home, cacheContent);
    if (home !== wikiHome() || !resolveSourceRef(source.id)) throw new Error("The source changed during the scan. Retry.");
    return entries;
  }

  async loadSource(absPath: string, options: { keywordOnly?: boolean; full?: boolean } = {}): Promise<number> {
    const source = resolveSourceRef(resolve(absPath));
    if (!source) return 0;
    return (await this.refreshSource(source.id, options)).files;
  }

  /** Compare text hashes even when mtimes are preserved. Only publish the new file
   * snapshot once SQLite accepts the update, so failed scans can be retried. */
  async refreshSource(selector: string, options: { keywordOnly?: boolean; full?: boolean } = {}) {
    const source = projectSource(selector);
    await this.vectorQueue.drain();
    // The scan and index publication must share the lock used by stdio edits.
    // Do not hold it during model inference.
    const { report, entries, index } = await withWorkspaceWrite(async () => {
      const entries = await this.scan(projectSource(source.id), true);
      const previous = readSourceIndex(source.id);
      const { report, updates, removed } = compareEntries(source.id, entries, previous);
      const rebuild = options.full || !sourceIndexExists(source.id) || !hasBm25Index(source.id) ||
        (entries.length > 0 && !Object.keys(previous).length);
      const changed = updates.length > 0 || removed.length > 0;

      if (changed || rebuild) {
        const docs = rebuild ? entries : updates;
        const contents = docs.map(entry => {
          const content = cache.getContent(entry.relPath, source.path, entry.contentHash);
          if (content === undefined) throw new Error("Document changed during indexing. Retry the refresh.");
          return { relPath: entry.relPath, content };
        });
        reconcileManifest(contents, removed, source.id);
        vec.removeEmbeddings(removed, source.id);
        for (const path of removed) cache.removeContent(path, source.path);
        const index = buildBm25Index(docs, source.id);
        if (rebuild) writeBm25Index(index, source.id);
        else applyBm25Changes(index, removed, source.id);
        idx.mergeIndex(entries, source.path);
        writeSourceIndex(source, entries);
      } else if (!options.keywordOnly) {
        cfg.setLastScan(new Date().toISOString());
      }
      return { report, entries, index: rebuild ? "rebuilt" as const : changed ? "updated" as const : "unchanged" as const };
    });

    const generatedChunks = !options.keywordOnly && cfg.getSemanticEnabled() && entries.length > 0
      ? await doGenerateEmbeddings(source.path, entries, source.id) : 0;
    return { ...report, index, generatedChunks };
  }

  async load(options: { full?: boolean; keywordOnly?: boolean } = {}): Promise<{ files: number; sources: number }> {
    const sources = cfg.getSources();
    let total = 0;
    for (const src of sources) total += await this.loadSource(src, options);
    return { files: total, sources: sources.length };
  }

  // ═══════════════ Search ═══════════════

  async context(options: ContextOptions = {}) {
    const source = projectSource(options.source);
    const query = options.query?.trim();
    if (options.query !== undefined && !query) throw new Error("Enter a query or omit it to resume this project.");
    const taskList = options.taskOffset !== undefined || options.includeClosed;
    if ((query || options.pathPrefix || options.projectOnly) && (options.taskId !== undefined || taskList)) {
      throw new Error("Task selection cannot be combined with query, pathPrefix or projectOnly.");
    }
    if (options.taskId !== undefined && taskList) {
      throw new Error("Pass a taskId or list task candidates separately.");
    }
    const hits = query ? await this.search(query, options.mode ?? "hybrid", { source: source.id, pathPrefix: options.pathPrefix }) : [];
    return assembleContext(source, { ...options, query }, hits);
  }

  remember(input: RememberInput) {
    return rememberDecision(input);
  }

  checkpoint(input: CheckpointInput, source?: string) {
    return appendCheckpoint(source, input);
  }

  minutes(taskId: string, source?: string, offset = 0, limit = 5, budget = 3000) {
    return checkpointHistory(projectSource(source), taskId, offset, limit, budget);
  }

  async search(
    query: string,
    mode: SearchMode = "keyword",
    scope?: SearchScope,
  ): Promise<SearchHit[]> {
    if (scope?.pathPrefix && !scope.source) {
      throw new Error("pathPrefix requires a source");
    }
    if (scope?.source) {
      const source = resolveSourceRef(scope.source);
      if (!source) throw new Error(`Unknown or ambiguous source: ${scope.source}`);
      if (!sourceIndexExists(source.id)) return [];
      const hits = await this.searchShard(query, mode, {
        sourceId: source.id,
        pathPrefix: scope.pathPrefix,
      });
      return this.maybeRerank(query, mode, hits);
    }

    const shards = listSourceRefs().filter((source) => sourceIndexExists(source.id));
    if (shards.length === 0) {
      return this.maybeRerank(query, mode, await this.searchShard(query, mode));
    }

    const hits: SearchHit[] = [];
    for (const source of shards) {
      hits.push(...await this.searchShard(query, mode, { sourceId: source.id }));
    }
    return this.maybeRerank(query, mode, hits.sort((a, b) => b.score - a.score));
  }

  private async searchShard(
    query: string,
    mode: SearchMode,
    scope?: SearchShardScope,
  ): Promise<SearchHit[]> {
    switch (mode) {
      case "keyword": return keywordSearch(query, scope);
      case "semantic": return semanticSearch(query, scope);
      case "hybrid": return hybridSearch(query, scope);
    }
  }

  /**
   * 精排严格位于全局 Hybrid/RRF 之后。任意精排失败都保留原结果与原顺序，
   * 因此它不会影响基础检索可用性。
   */
  private async maybeRerank(
    query: string,
    mode: SearchMode,
    hybridResults: SearchHit[],
  ): Promise<SearchHit[]> {
    if (mode !== "hybrid" || hybridResults.length === 0) return hybridResults;

    const config = getRerankerConfig();
    if (config.enabled !== true) {
      await this.disposeOwnedReranker();
      return hybridResults;
    }

    try {
      validateRerankerConfig(config);
      const configKey = JSON.stringify(config);
      if (!this.reranker) {
        this.reranker = new BgeReranker(config);
        this.rerankerConfigKey = configKey;
      } else if (!this.injectedReranker && this.rerankerConfigKey !== configKey) {
        await this.disposeOwnedReranker();
        this.reranker = new BgeReranker(config);
        this.rerankerConfigKey = configKey;
      }

      const candidates = hybridResults.slice(0, config.inputTopK)
        .map((hit, index) => ({ ...hit, originalRank: index + 1 }));
      const reranked = await this.reranker.rerank(query, candidates, {
        maxLength: config.maxLength,
        batchSize: config.batchSize,
      });
      if (reranked.length !== candidates.length) {
        throw new Error(`reranker returned ${reranked.length} hits for ${candidates.length} candidates`);
      }
      return reranked.slice(0, config.outputTopK);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.warn(`[pwiki] reranker failed; returning Hybrid/RRF ranking: ${message}`);
      return hybridResults;
    }
  }

  private async disposeOwnedReranker(): Promise<void> {
    if (this.injectedReranker || !this.reranker) return;
    try { await this.reranker.dispose?.(); }
    catch (error) {
      this.warn(`[pwiki] reranker cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    finally {
      this.reranker = null;
      this.rerankerConfigKey = "";
    }
  }

  // ═══════════════ Entries (CRUD) ═══════════════

  readEntry(
    pathOrRelPath: string,
    sourceSelector?: string,
  ): { entry: FileEntry; content: string } | null {
    let relPath: string;
    try { relPath = normalizeRelPath(pathOrRelPath); } catch { return null; }
    if (!relPath) return null;
    if (sourceSelector) {
      const source = resolveSourceRef(sourceSelector);
      if (!source) return null;
      const entry = readSourceIndex(source.id)[relPath];
      if (!entry || !pathMatchesPrefix(entry.relPath, relPath)) return null;

      const doc = currentDocument(source, entry);
      return doc ? { entry, content: doc.text } : null;
    }

    // Legacy global lookup only accepts relative paths.
    let entry = idx.getEntry(relPath);
    if (!entry) {
      // Try matching by basename across all sources
      const all = idx.getIndex();
      for (const [key, e] of Object.entries(all)) {
        if (e.relPath === relPath || (!relPath.includes("/") && basename(key) === relPath)) {
          entry = e;
          break;
        }
      }
    }
    if (!entry) return null;

    let content = cache.getContent(entry.relPath, entry.sourceDir);
    if (!content) {
      try { content = readFileSync(resolve(entry.sourceDir, entry.relPath), "utf-8"); }
      catch { return null; }
    }
    return { entry, content };
  }

  /**
   * Resolve a mutation target without falling back to the global relPath map.
   *
   * Existing single-source callers may continue omitting sourceSelector. Once
   * more than one loaded source contains the same relative path, the target is
   * intentionally considered ambiguous and the mutation is rejected.
   */
  private resolveMutationEntry(
    relPath: string,
    sourceSelector?: string,
  ): { entry: FileEntry; source: SourceRef } | null {
    let normalizedPath: string;
    try {
      normalizedPath = normalizeMarkdownRelPath(relPath);
    } catch {
      return null;
    }

    if (sourceSelector !== undefined) {
      const source = resolveSourceRef(sourceSelector);
      if (!source) return null;
      const result = this.readEntry(normalizedPath, source.id);
      return result ? { entry: result.entry, source } : null;
    }

    const matches = listSourceRefs()
      .map((source) => {
        const result = this.readEntry(normalizedPath, source.id);
        return result ? { entry: result.entry, source } : null;
      })
      .filter((match): match is { entry: FileEntry; source: SourceRef } => !!match);
    return matches.length === 1 ? matches[0] : null;
  }

  async createEntry(
    sourceDir: string, relPath: string, title?: string,
    tags: string[] = [], content = "",
  ): Promise<string> {
    sourceDir = resolve(sourceDir);
    const source = resolveSourceRef(sourceDir);
    if (!source) return "source-not-found: " + sourceDir;
    sourceDir = source.path;

    let normalizedPath: string;
    try {
      normalizedPath = normalizeMarkdownRelPath(relPath);
    } catch (error) {
      return `invalid-path: ${error instanceof Error ? error.message : String(error)}`;
    }
    const finalPath = normalizedPath;
    let finalAbs: string;
    try { finalAbs = entryDestination(sourceDir, normalizedPath); }
    catch { return "write-failed: invalid entry parent"; }

    const fm = [
      "---",
      "title: " + (title || basename(finalPath, ".md")),
      "tags: [" + tags.join(", ") + "]",
      "created: " + new Date().toISOString(),
      "---", "",
    ].join("\n");
    const fullContent = fm + content;

    try {
      mkdirSync(dirname(finalAbs), { recursive: true });
      writeFileSync(finalAbs, fullContent, { encoding: "utf-8", flag: "wx" });
    } catch (error) {
      const cause = error as NodeJS.ErrnoException;
      if (cause.code === "EEXIST" && cause.syscall === "open") return "exists: " + normalizedPath;
      return "write-failed: repository write failed";
    }

    const entry = parseFileEntry(sourceDir, finalAbs);
    if (entry) {
      idx.mergeIndex([entry]);
      cache.setContent(entry.relPath, fullContent, entry.sourceDir);
      upsertSourceEntries(source, [entry]);
      markFileContentChanged(entry.relPath, fullContent, source.id);
      this.updateBm25AfterChange(source, entry);
      await this.updateVectorsAfterChange(source, entry);
    }
    return normalizedPath;
  }

  async renameEntry(relPath: string, newTitle: string, sourceSelector?: string): Promise<boolean> {
    const resolved = this.resolveMutationEntry(relPath, sourceSelector);
    if (!resolved) return false;
    const { entry, source } = resolved;

    const fullPath = resolveWithinSource(source.path, entry.relPath);
    const original = lstatSync(fullPath, {throwIfNoEntry:false});
    if (!original?.isFile() || original.nlink !== 1) return false;

    let content: string;
    try { content = readFileSync(fullPath, "utf-8"); } catch { return false; }

    const fm = frontmatterBounds(content);
    const titleLine = `title: ${newTitle}`;
    let newContent: string;
    if (fm) {
      const fields = content.slice(fm.start, fm.end);
      const titleField = /^title:[^\r\n]*/m;
      const updated = titleField.test(fields)
        ? fields.replace(titleField, () => titleLine)
        : titleLine + fm.eol + fields;
      newContent = content.slice(0, fm.start) + updated + content.slice(fm.end);
    } else {
      const eol = content.match(/\r?\n/)?.[0] ?? "\n";
      const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
      newContent = bom + ["---", titleLine, "---", "", content.slice(bom.length)].join(eol);
    }

    writeFileSync(fullPath, newContent, "utf-8");
    cache.setContent(entry.relPath, newContent, entry.sourceDir);

    entry.title = newTitle;
    entry.contentHash = markdownHash(newContent);
    entry.mtime = statSync(fullPath).mtime.toISOString();
    idx.mergeIndex([entry]);
    upsertSourceEntries(source, [entry]);
    markFileContentChanged(entry.relPath, newContent, source.id);
    this.updateBm25AfterChange(source, entry);
    await this.updateVectorsAfterChange(source, entry);
    return true;
  }

  async moveEntry(relPath: string, newRelPath: string, sourceSelector?: string): Promise<boolean> {
    return (await this.moveEntryResult(relPath, newRelPath, sourceSelector)) === "moved";
  }

  async moveEntryResult(relPath: string, newRelPath: string, sourceSelector?: string): Promise<"moved" | "occupied" | "unavailable"> {
    const resolved = this.resolveMutationEntry(relPath, sourceSelector);
    if (!resolved) return "unavailable";
    const { entry, source } = resolved;

    const normalizedOldPath = entry.relPath;
    let normalizedNewPath: string;
    let dstFile: string;
    try {
      normalizedNewPath = normalizeMarkdownRelPath(newRelPath);
      dstFile = entryDestination(source.path, normalizedNewPath);
    } catch {
      return "unavailable";
    }
    const srcFile = resolveWithinSource(source.path, normalizedOldPath);
    if (!existsSync(srcFile)) return "unavailable";

    try {
      if (lstatSync(dstFile, { throwIfNoEntry: false })) return "occupied";
      mkdirSync(dirname(dstFile), { recursive: true });
      renameSync(srcFile, dstFile);
    } catch { return "unavailable"; }

    const newEntry = parseFileEntry(entry.sourceDir, dstFile);
    if (newEntry) {
      idx.updateEntryPath(normalizedOldPath, newEntry.relPath, newEntry);
      removeSourceEntry(source.id, normalizedOldPath);
      removeFileState(normalizedOldPath, source.id);
      cache.removeContent(normalizedOldPath, entry.sourceDir);
      upsertSourceEntries(source, [newEntry]);
      let newContent = "";
      try {
        newContent = readFileSync(dstFile, "utf-8");
        cache.setContent(newEntry.relPath, newContent, newEntry.sourceDir);
      } catch {}
      markFileContentChanged(newEntry.relPath, newContent, source.id);
      this.updateBm25AfterChange(source, newEntry, normalizedOldPath);
      await this.updateVectorsAfterChange(source, newEntry, normalizedOldPath);
    }
    return "moved";
  }

  async deleteEntry(relPath: string, sourceSelector?: string): Promise<boolean> {
    const resolved = this.resolveMutationEntry(relPath, sourceSelector);
    if (!resolved) return false;
    const { entry, source } = resolved;

    const normalizedPath = entry.relPath;
    const fullPath = resolveWithinSource(source.path, normalizedPath);
    if (!existsSync(fullPath)) return false;

    try { unlinkSync(fullPath); } catch { return false; }

    this.vectorQueue.cancelPrefix(`${source.id}\0embed\0${normalizedPath}`);
    idx.removeEntry(normalizedPath);
    removeSourceEntry(source.id, normalizedPath);
    removeFileState(normalizedPath, source.id);
    cache.removeContent(normalizedPath, entry.sourceDir);
    vec.removeEmbedding(normalizedPath, source.id);

    if (hasBm25Index(source.id)) applyBm25Changes(buildBm25Index([], source.id), [normalizedPath], source.id);

    // 兼容未注册 source 的旧全局索引模式。
    if (!resolveSourceRef(source.id)) {
      const globalIndex = readBm25Index();
      if (globalIndex) {
        removeDocFromIndex(normalizedPath, globalIndex);
        writeBm25Index(globalIndex);
        writeBm25Stats(bm25StatsFromIndex(globalIndex));
      }
    }
    return true;
  }

  async modifyEntry(sourceDir: string, relPath: string, content: string): Promise<boolean> {
    sourceDir = resolve(sourceDir);
    const source = resolveSourceRef(sourceDir);
    if (!source) return false;

    let normalizedPath: string;
    try {
      normalizedPath = normalizeMarkdownRelPath(relPath);
    } catch {
      return false;
    }
    const fullPath = resolveWithinSource(source.path, normalizedPath);
    if (!this.readEntry(normalizedPath, source.id)) return false;
    try {
      const original = lstatSync(fullPath, {throwIfNoEntry:false});
      if (!original?.isFile() || original.nlink !== 1) return false;
      writeFileSync(fullPath, content, "utf-8");
      cache.setContent(normalizedPath, content, source.path);
      const entry = parseFileEntry(source.path, fullPath);
      if (entry) {
        idx.mergeIndex([entry]);
        upsertSourceEntries(source, [entry]);
        markFileContentChanged(entry.relPath, content, source.id);
        this.updateBm25AfterChange(source, entry);
        await this.updateVectorsAfterChange(source, entry);
      }
      return true;
    } catch { return false; }
  }

  /** 单文件 BM25 SQLite 事务更新；缺失索引时才全量构建一次。 */
  private updateBm25AfterChange(
    source: SourceRef,
    entry: FileEntry,
    previousRelPath?: string,
  ): void {
    if (!hasBm25Index(source.id)) {
      writeBm25Index(
        buildBm25Index(Object.values(readSourceIndex(source.id)), source.id),
        source.id,
      );
    } else {
      const documentIndex = buildBm25Index([entry], source.id);
      upsertBm25Document(
        documentIndex,
        entry.relPath,
        source.id,
        previousRelPath,
      );
    }

    // 未注册 source 的兼容模式才维护全局副本；正常搜索直接聚合 source shard。
    if (!resolveSourceRef(source.id)) {
      if (!hasBm25Index()) {
        const globalIndex = buildBm25Index();
        writeBm25Index(globalIndex);
        writeBm25Stats(bm25StatsFromIndex(globalIndex));
      } else {
        const documentIndex = buildBm25Index([entry], source.id);
        upsertBm25Document(documentIndex, entry.relPath, undefined, previousRelPath);
      }
    }
  }

  private async updateVectorsAfterChange(
    source: SourceRef,
    entry: FileEntry,
    previousRelPath?: string,
  ): Promise<void> {
    if (previousRelPath && previousRelPath !== entry.relPath) {
      const task: VectorMaintenanceTask = { kind: "remove", source, relPath: previousRelPath };
      if (this.useBackgroundEmbeddings) {
        this.vectorQueue.enqueue(`${source.id}\0remove\0${previousRelPath}`, task);
      } else {
        await this.runVectorMaintenance(task);
      }
    }
    if (!cfg.getSemanticEnabled()) return;

    const task: VectorMaintenanceTask = { kind: "embed", source, relPath: entry.relPath };
    if (this.useBackgroundEmbeddings) {
      this.vectorQueue.enqueue(`${source.id}\0embed\0${entry.relPath}`, task);
      return;
    }
    await this.runVectorMaintenance(task);
  }

  private async runVectorMaintenance(task: VectorMaintenanceTask): Promise<void> {
    if (task.kind === "remove") {
      vec.removeEmbedding(task.relPath, task.source.id);
      return;
    }
    if (!cfg.getSemanticEnabled() || !sourceIndexExists(task.source.id)) return;
    const entry = readSourceIndex(task.source.id)[task.relPath];
    if (!entry) return;
    let expectedMd5 = "";
    try {
      expectedMd5 = computeMD5(readFileSync(resolveWithinSource(task.source.path, task.relPath), "utf-8"));
    } catch { return; }
    await doGenerateEmbeddings(
      task.source.path,
      [entry],
      task.source.id,
      (relPath) => sourceIndexExists(task.source.id)
        && readSourceIndex(task.source.id)[relPath] !== undefined,
    );
    if (!cfg.getSemanticEnabled() || !sourceIndexExists(task.source.id)) return;
    const state = getFileState(task.relPath, task.source.id);
    let currentMd5 = "";
    try {
      currentMd5 = computeMD5(readFileSync(resolveWithinSource(task.source.path, task.relPath), "utf-8"));
    } catch { return; }
    if (currentMd5 !== expectedMd5) return; // 已被后续编辑取代，等待合并后的下一任务。
    if (!state?.hasSemanticVectors || state.semanticMd5 !== currentMd5) {
      throw new Error(`Vector update did not complete: ${task.relPath}`);
    }
  }

  backgroundVectorStatus(): BackgroundQueueStatus {
    return this.vectorQueue.status();
  }

  async waitForBackgroundTasks(): Promise<void> {
    await this.vectorQueue.drain();
  }

  /** Drain owned work and release this engine's BM25/reranker resources. */
  async dispose(): Promise<void> {
    await this.waitForBackgroundTasks();
    await this.disposeOwnedReranker();
    closeBm25Databases();
  }

  // ═══════════════ Chunk Read ═══════════════

  /**
   * 读取指定 chunk 的内容
   */
  readChunk(
    relPath: string,
    chunkIndex: number,
    sourceSelector?: string,
  ): ChunkReadResult | null {
    const result = this.readEntry(relPath, sourceSelector);
    if (!result) return null;
    const { entry, content } = result;
    if (entry.contentHash && markdownHash(content) !== entry.contentHash) return null;
    const sourceId = sourceSelector
      ? resolveSourceRef(sourceSelector)?.id
      : sourceRefForPath(entry.sourceDir).id;
    const state = getFileState(entry.relPath, sourceId);
    if (state && (!state.hasSemanticVectors || (state.semanticMd5 ?? state.md5) !== state.md5)) return null;

    const chunkKey = `${entry.relPath.replace(/\\/g, "/")}###${chunkIndex}`;
    const scopedChunkInfo = vec.getChunkInfo(sourceId);
    const ci = scopedChunkInfo[chunkKey] ?? (sourceSelector ? undefined : vec.getChunkInfo()[chunkKey]);
    if (!ci) return null;

    const lines = content.split("\n");
    const chunkContent = lines.slice((ci.startLine ?? 1) - 1, ci.endLine).join("\n");

    return {
      relPath,
      title: entry.title,
      chunkIndex,
      heading: ci.heading,
      headingPath: ci.headingPath,
      startLine: ci.startLine ?? 1,
      endLine: ci.endLine ?? lines.length,
      content: chunkContent,
    };
  }

  /**
   * 读取 chunk 及其前后相邻 chunk
   */
  readChunkContext(
    relPath: string,
    chunkIndex: number,
    before = 1,
    after = 1,
    sourceSelector?: string,
  ): ChunkContextResult | null {
    const current = this.readChunk(relPath, chunkIndex, sourceSelector);
    if (!current) return null;

    const previous: ChunkReadResult[] = [];
    const next: ChunkReadResult[] = [];

    for (let i = 1; i <= before; i++) {
      const prev = this.readChunk(relPath, chunkIndex - i, sourceSelector);
      if (prev) previous.unshift(prev);
    }
    for (let i = 1; i <= after; i++) {
      const nxt = this.readChunk(relPath, chunkIndex + i, sourceSelector);
      if (nxt) next.push(nxt);
    }

    return { current, previous, next };
  }

  // ═══════════════ Semantic ═══════════════

  get semanticEnabled(): boolean { return cfg.getSemanticEnabled(); }

  async checkSemanticRuntime(): Promise<void> {
    await loadSemanticRuntime();
  }

  async enableSemantic(modelId?: string): Promise<{ ok: boolean; msg: string }> {
    if (modelId) {
      const m = findModel(modelId);
      if (!m) return { ok: false, msg: "Unknown model: " + modelId };
      selectModel(modelId);
    }
    const ok = await emb.initialize();
    if (!ok) return { ok: false, msg: "Init failed: " + (emb.getInitError() || "unknown") };
    cfg.setSemanticEnabled(true);
    return {
      ok: true,
      msg: `Semantic search ON. Model: ${emb.getModelName()}. Source: ${emb.getModelSource()}`,
    };
  }

  disableSemantic(): void { cfg.setSemanticEnabled(false); }

  async generateEmbeddings(sourceDir?: string): Promise<{ embedded: number }> {
    await this.vectorQueue.drain();
    if (!emb.isAvailable()) await emb.initialize();
    const sources = sourceDir
      ? [resolveSourceRef(sourceDir)].filter((source): source is SourceRef => !!source)
      : listSourceRefs();
    let total = 0;
    for (const source of sources) {
      const entries = Object.values(readSourceIndex(source.id));
      total += await doGenerateEmbeddings(source.path, entries, source.id);
    }
    return { embedded: total };
  }

  // ═══════════════ Model ═══════════════

  async downloadModel(modelId?: string): Promise<{ ok: boolean; msg: string }> {
    return emb.downloadModel(modelId);
  }

  listModels(): ModelInfo[] { return getModels(); }

  registerEmbeddingModel(input: RegisterLocalModelInput): ModelInfo { return registerLocalModel(input); }

  /** Persist the active embedding model selection without starting a model load. */
  selectModel(modelId: string): ModelInfo | null { return selectModel(modelId); }

  // ═══════════════ LLM Compile ═══════════════

  get llmInfo() {
    // 通用环境变量优先，兼容旧变量名
    const apiKey = process.env.LLM_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || "";
    const apiBase = process.env.LLM_API_BASE || (process.env.DEEPSEEK_API_KEY && !process.env.OPENAI_API_KEY
      ? "https://api.deepseek.com/v1"
      : process.env.OPENAI_API_KEY ? "https://api.openai.com/v1" : "");
    const model = process.env.LLM_MODEL || "deepseek-chat";
    return { apiBase, model, hasKey: !!apiKey };
  }

  compileStatus(sourceDir?: string) {
    const sources = sourceDir
      ? [resolveSourceRef(sourceDir)].filter((source): source is SourceRef => !!source)
      : listSourceRefs().filter((source) => sourceIndexExists(source.id));
    if (sources.length === 0) {
      const all = Object.keys(idx.getIndex())
        .filter(p => !sourceDir || idx.getIndex()[p]?.sourceDir === sourceDir);
      const compiled: string[] = [];
      const uncompiled: string[] = [];
      for (const relPath of all) {
        const state = getFileState(relPath);
        if (state?.llmCompiled) compiled.push(relPath);
        else uncompiled.push(relPath);
      }
      return { total: all.length, compiled: compiled.length, uncompiled };
    }

    const compiled: string[] = [];
    const uncompiled: string[] = [];
    for (const source of sources) {
      const states = getManifest(source.id).files;
      for (const relPath of Object.keys(readSourceIndex(source.id))) {
        const state = states[relPath];
        if (state?.llmCompiled) compiled.push(relPath);
        else uncompiled.push(relPath);
      }
    }
    return { total: compiled.length + uncompiled.length, compiled: compiled.length, uncompiled };
  }

  getCompilePrompt(
    relPath: string,
    sourceSelector?: string,
  ): { system: string; user: string; sourceMD5: string } | null {
    const result = this.readEntry(relPath, sourceSelector);
    if (!result) return null;

    return {
      system: FILE_LLM_SYSTEM_PROMPT,
      user: buildFileLLMPrompt(relPath, result.content),
      sourceMD5: computeMD5(result.content),
    };
  }

  async storeCompiled(
    relPath: string,
    data: FileLLMData,
    opts?: { source?: string; sourceMD5?: string; model?: string },
  ): Promise<boolean> {
    await this.vectorQueue.drain();
    const result = this.readEntry(relPath, opts?.source);
    if (!result) return false;
    const expectedMD5 = opts?.sourceMD5 ?? computeMD5(result.content);
    return storeFileLLMVector(
      result.entry.sourceDir,
      result.entry.relPath,
      data,
      opts?.model,
      expectedMD5,
    );
  }

  async compileFile(
    relPath: string,
    opts?: { model?: string; force?: boolean; source?: string },
  ): Promise<{ ok: boolean; msg: string }> {
    await this.vectorQueue.drain();
    const result = this.readEntry(relPath, opts?.source);
    if (!result) return { ok: false, msg: "Not found: " + relPath };
    const { entry } = result;
    const source = sourceRefForPath(entry.sourceDir);
    const sourceId = sourceIndexExists(source.id) ? source.id : undefined;

    // 跳过已编译（除非 force）
    if (!opts?.force) {
      const currentMd5 = computeMD5(result.content);
      if (!isCompilationStale(entry.relPath, currentMd5, sourceId)) {
        return { ok: false, msg: "Already compiled: " + entry.relPath + " (use --force to recompile)" };
      }
    }

    const prompt = buildFileLLMPrompt(entry.relPath, result.content);
    const { hasKey, apiBase, model } = this.llmInfo;
    if (!hasKey) return { ok: false, msg: "No API key. Set LLM_API_KEY or DEEPSEEK_API_KEY" };
    const actualKey = process.env.LLM_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || "";

    const useModel = opts?.model || model;

    try {
      // P2.12: 按 provider 能力组装参数
      const supportsJsonMode = process.env.LLM_JSON_MODE !== "off";
      const supportsThinking = process.env.LLM_THINKING_PARAM !== "off";

      const body: Record<string, any> = {
        model: useModel,
        messages: [
          { role: "system", content: FILE_LLM_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        temperature: 0.1,
      };
      if (supportsJsonMode) {
        body.response_format = { type: "json_object" };
      }
      if (supportsThinking) {
        body.thinking = { type: "disabled" };
      }

      const res = await fetch(apiBase + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + actualKey },
        body: JSON.stringify(body),
      });
      const data = await res.json() as any;
      if (!res.ok) {
        return { ok: false, msg: `API ${res.status}: ${JSON.stringify(data).slice(0, 300)}` };
      }
      const raw = data?.choices?.[0]?.message?.content || "";
      const parsed = parseFileLLMResult(raw);
      if (!parsed) return { ok: false, msg: "Invalid JSON from LLM: " + raw.slice(0, 200) };

      const stored = await storeFileLLMVector(
        entry.sourceDir,
        entry.relPath,
        parsed,
        useModel,
        computeMD5(result.content),
      );
      if (!stored) {
        return { ok: false, msg: `Compilation became stale or vector storage failed: ${entry.relPath}` };
      }
      return { ok: true, msg: `Compiled: ${entry.relPath} → "${parsed.topic}"` };
    } catch (e: any) {
      return { ok: false, msg: "LLM error: " + e.message };
    }
  }

  async compileAll(sourceDir?: string, limit = 10, opts?: { model?: string; force?: boolean }): Promise<{ compiled: number; skipped: number; failed: number; msgs: string[] }> {
    let compiled = 0, skipped = 0, failed = 0;
    const msgs: string[] = [];
    const sources = sourceDir
      ? [resolveSourceRef(sourceDir)].filter((source): source is SourceRef => !!source)
      : listSourceRefs().filter((source) => sourceIndexExists(source.id));
    if (sources.length === 0) {
      const entries = Object.values(idx.getIndex()).filter(
        (entry) => !sourceDir || entry.sourceDir === sourceDir,
      );
      for (const entry of entries) {
        if (compiled >= limit) break;
        const r = await this.compileFile(entry.relPath, opts);
        if (r.ok) { compiled++; msgs.push("  " + r.msg); }
        else if (r.msg.startsWith("Already compiled")) { skipped++; }
        else { failed++; msgs.push("  FAIL: " + r.msg); }
      }
      return { compiled, skipped, failed, msgs };
    }
    for (const source of sources) {
      for (const entry of Object.values(readSourceIndex(source.id))) {
        if (compiled >= limit) break;
        const r = await this.compileFile(entry.relPath, { ...opts, source: source.id });
        if (r.ok) { compiled++; msgs.push("  " + r.msg); }
        else if (r.msg.startsWith("Already compiled")) { skipped++; }
        else { failed++; msgs.push("  FAIL: " + r.msg); }
      }
      if (compiled >= limit) break;
    }
    return { compiled, skipped, failed, msgs };
  }

  // ═══════════════ Status ═══════════════

  status(selector?: string): WikiStatus {
    const c = cfg.readConfig();
    const sources = selector === undefined ? listSourceRefs() : [projectSource(selector)];
    const model = getCurrentModel();
    let compiled = 0, centroid = false;
    const sourceStates = sources.map(source => {
      const indexed = sourceIndexExists(source.id);
      const entries = indexed ? Object.values(readSourceIndex(source.id)) : [];
      const states = indexed ? getManifest(source.id).files : {};
      const eligible = new Map<string, number>();
      let hashedFiles = 0;
      for (const entry of entries) {
        if (entry.contentHash) hashedFiles++;
        const state = states[entry.relPath];
        if (state?.llmCompiled) compiled++;
        if (state?.hasSemanticVectors && (state.semanticMd5 ?? state.md5) === state.md5) {
          eligible.set(entry.relPath, state.astChunkCount);
        }
      }
      const vectors = vec.vectorsStats(source.id, eligible);
      centroid ||= vectors.centroid;
      const embeddedFiles = vectors.model === model.hfRepo && vectors.dim === model.dim ? vectors.coveredFiles : 0;
      let available = false;
      try { available = statSync(source.path).isDirectory(); } catch { /* unmounted source */ }
      return {
        id: source.id, name: source.name, indexed, available, files: entries.length, hashedFiles, embeddedFiles, embeddings: vectors.embeddings,
        needsRefresh: !indexed || hashedFiles !== entries.length ||
          (c.semanticEnabled && embeddedFiles < entries.length),
      };
    });
    const legacy = sources.length === 0 ? vec.vectorsStats() : undefined;
    const rerankerConfig = getRerankerConfig();
    const rerankerStatus = this.reranker?.status?.();
    return {
      sources: sources.map(source => source.id),
      sourcePathHint: "For local administration only: pwiki source-path <source-id>. Repository operations use IDs and relative paths.",
      sourceStates,
      files: legacy ? idx.indexStats().files : sourceStates.reduce((n, s) => n + s.files, 0),
      lastScan: c.lastScan,
      semantic: c.semanticEnabled,
      embeddings: legacy?.embeddings ?? sourceStates.reduce((n, s) => n + s.embeddings, 0),
      centroid: legacy?.centroid ?? centroid,
      model: model.id,
      modelDim: model.dim,
      compiled: legacy ? getManifestStats().compiled : compiled,
      backgroundVectors: withoutNativeError(this.vectorQueue.status(), "Background indexing failed."),
      reranker: {
        ...rerankerConfig,
        loaded: rerankerStatus?.loaded ?? (this.reranker !== null),
        runtimeModel: rerankerStatus?.runtimeModel,
        lastError: rerankerStatus?.lastError ? "Optional reranking failed." : undefined,
      },
    };
  }
}
