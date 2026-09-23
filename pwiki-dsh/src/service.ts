import { WikiEngine } from "@llangtop/pwiki-core";
import type { FileEntry, ChunkReadResult, ChunkContextResult } from "@llangtop/pwiki-core";
import { basename } from "node:path";
import { PwikiError } from "./errors.js";
import type {
  PwikiDshConfig,
  PwikiDshService,
  PwikiEntry,
  PwikiFilePage,
  PwikiSearchRequest,
  PwikiSearchResult,
  PwikiSource,
} from "./types.js";

function sourceId(entry: FileEntry, engine: WikiEngine): string {
  return engine.sourceRefs.find((source) => source.path === entry.sourceDir)?.id ?? entry.sourceDir;
}

export class PwikiService implements PwikiDshService {
  readonly engine: WikiEngine;
  private readonly maxResults: number;
  private readonly maxContentChars: number;

  constructor(config: PwikiDshConfig = {}) {
    this.engine = new WikiEngine({
      basePath: config.basePath,
      modelId: config.modelId,
      backgroundEmbeddings: config.backgroundEmbeddings ?? true,
    });
    this.maxResults = Math.max(1, config.maxResults ?? 20);
    this.maxContentChars = Math.max(1, config.maxContentChars ?? 40000);
  }

  status() { return this.engine.status(); }

  listSources(): PwikiSource[] {
    return this.engine.sourceRefs.map((source) => ({
      id: source.id,
      name: source.name,
      fileCount: this.engine.listFiles(source.id).length,
    }));
  }

  listFiles(source: string, pathPrefix = "", limit = this.maxResults): PwikiFilePage {
    if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1) throw new PwikiError("INVALID_REQUEST", "limit must be a positive integer");
    if (source.trim() === "") throw new PwikiError("INVALID_REQUEST", "source is required");
    if (pathPrefix.includes("..")) throw new PwikiError("INVALID_PATH", "pathPrefix must stay inside the source");
    if (!this.engine.sourceRefs.some((candidate) => candidate.id === source || candidate.name === source || candidate.path === source)) {
      throw new PwikiError("SOURCE_NOT_FOUND", "source was not found");
    }
    const entries = this.engine.listFiles(source, pathPrefix);
    const normalizedPrefix = pathPrefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const directories = new Map<string, { sourceId: string; relPath: string; name: string; kind: "directory" }>();
    for (const entry of entries) {
      const relative = normalizedPrefix && entry.relPath.startsWith(`${normalizedPrefix}/`)
        ? entry.relPath.slice(normalizedPrefix.length + 1)
        : entry.relPath;
      const first = relative.split("/")[0];
      if (relative.includes("/")) {
        const relPath = normalizedPrefix ? `${normalizedPrefix}/${first}` : first;
        directories.set(relPath, { sourceId: source, relPath, name: first, kind: "directory" });
      }
    }
    const fileItems = entries.filter((entry) => {
      const relative = normalizedPrefix && entry.relPath.startsWith(`${normalizedPrefix}/`)
        ? entry.relPath.slice(normalizedPrefix.length + 1)
        : entry.relPath;
      return !relative.includes("/");
    }).map((entry) => ({
      sourceId: source,
      relPath: entry.relPath,
      name: basename(entry.relPath),
      kind: "file" as const,
      title: entry.title,
      tags: [...entry.tags],
      mtime: entry.mtime,
    }));
    const allItems = [...directories.values(), ...fileItems].sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1,
    );
    const items = allItems.slice(0, Math.min(limit, this.maxResults));
    return {
      sourceId: source,
      pathPrefix,
      items,
      total: allItems.length,
      truncated: allItems.length > items.length,
    };
  }

  async search(request: PwikiSearchRequest): Promise<PwikiSearchResult> {
    if (request.query.trim() === "") throw new PwikiError("INVALID_REQUEST", "query must not be empty");
    if (request.pathPrefix && !request.source) throw new PwikiError("INVALID_REQUEST", "pathPrefix requires source");
    const mode = request.mode ?? "hybrid";
    const hits = await this.engine.search(request.query, mode, {
      source: request.source,
      pathPrefix: request.pathPrefix,
    });
    const limit = Math.max(1, Math.min(request.limit ?? this.maxResults, this.maxResults));
    const page = Math.max(1, request.page ?? 1);
    const results = hits.slice((page - 1) * limit, page * limit).map((hit) => {
      const resolved = hit.sourceId ?? request.source ?? this.engine.sourceRefs.find((source) => source.path === hit.sourceDir)?.id;
      if (!resolved) throw new PwikiError("INTERNAL", "search result has no source reference");
      const { sourceDir: _sourceDir, ...publicHit } = hit;
      return { ...publicHit, sourceId: resolved };
    });
    const status = this.engine.status();
    return {
      query: request.query,
      mode,
      results,
      total: hits.length,
      source: request.source,
      pathPrefix: request.pathPrefix,
      status: { semantic: status.semantic, embeddings: status.embeddings, files: status.files },
    };
  }

  readEntry(source: string, relPath: string): PwikiEntry | null {
    if (!source.trim() || !relPath.trim()) throw new PwikiError("INVALID_REQUEST", "source and relPath are required");
    if (relPath.includes("..") || relPath.startsWith("/")) throw new PwikiError("INVALID_PATH", "relPath must stay inside the source");
    const result = this.engine.readEntry(relPath, source);
    if (!result) return null;
    const content = result.content.slice(0, this.maxContentChars);
    return {
      sourceId: sourceId(result.entry, this.engine),
      relPath: result.entry.relPath,
      title: result.entry.title,
      tags: [...result.entry.tags],
      content,
      truncated: result.content.length > content.length,
    };
  }

  readChunk(source: string, relPath: string, chunkIndex: number): ChunkReadResult | null {
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) throw new PwikiError("INVALID_REQUEST", "chunkIndex must be a non-negative integer");
    return this.engine.readChunk(relPath, chunkIndex, source);
  }

  readContext(source: string, relPath: string, chunkIndex: number, before = 1, after = 1): ChunkContextResult | null {
    return this.engine.readChunkContext(relPath, chunkIndex, before, after, source);
  }
}
