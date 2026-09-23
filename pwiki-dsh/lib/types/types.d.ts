import type { ChunkContextResult, ChunkReadResult, SearchHit, SearchMode, WikiStatus } from "@llangtop/pwiki-core";
export interface PwikiDshConfig {
    basePath?: string;
    modelId?: string;
    backgroundEmbeddings?: boolean;
    maxResults?: number;
    maxContentChars?: number;
}
export interface PwikiSource {
    id: string;
    name: string;
    fileCount: number;
}
export interface PwikiFile {
    sourceId: string;
    relPath: string;
    name: string;
    kind: "file" | "directory";
    title?: string;
    tags?: string[];
    mtime?: string;
}
export interface PwikiFilePage {
    sourceId: string;
    pathPrefix: string;
    items: PwikiFile[];
    total: number;
    truncated: boolean;
}
export interface PwikiEntry {
    sourceId: string;
    relPath: string;
    title: string;
    tags: string[];
    content: string;
    truncated: boolean;
}
export interface PwikiSearchRequest {
    query: string;
    mode?: SearchMode;
    source?: string;
    pathPrefix?: string;
    page?: number;
    limit?: number;
}
export type PwikiSearchHit = Omit<SearchHit, "sourceDir"> & {
    sourceId: string;
};
export interface PwikiSearchResult {
    query: string;
    mode: SearchMode;
    results: PwikiSearchHit[];
    total: number;
    source?: string;
    pathPrefix?: string;
    status: Pick<WikiStatus, "semantic" | "embeddings" | "files">;
}
export interface PwikiDshService {
    status(): WikiStatus;
    listSources(): PwikiSource[];
    listFiles(source: string, pathPrefix?: string, limit?: number): PwikiFilePage;
    search(request: PwikiSearchRequest): Promise<PwikiSearchResult>;
    readEntry(source: string, relPath: string): PwikiEntry | null;
    readChunk(source: string, relPath: string, chunkIndex: number): ChunkReadResult | null;
    readContext(source: string, relPath: string, chunkIndex: number, before?: number, after?: number): ChunkContextResult | null;
}
//# sourceMappingURL=types.d.ts.map