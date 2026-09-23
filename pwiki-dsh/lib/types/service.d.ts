import { WikiEngine } from "@llangtop/pwiki-core";
import type { ChunkReadResult, ChunkContextResult } from "@llangtop/pwiki-core";
import type { PwikiDshConfig, PwikiDshService, PwikiEntry, PwikiFilePage, PwikiSearchRequest, PwikiSearchResult, PwikiSource } from "./types.js";
export declare class PwikiService implements PwikiDshService {
    readonly engine: WikiEngine;
    private readonly maxResults;
    private readonly maxContentChars;
    constructor(config?: PwikiDshConfig);
    status(): import("@llangtop/pwiki-core").WikiStatus;
    listSources(): PwikiSource[];
    listFiles(source: string, pathPrefix?: string, limit?: number): PwikiFilePage;
    search(request: PwikiSearchRequest): Promise<PwikiSearchResult>;
    readEntry(source: string, relPath: string): PwikiEntry | null;
    readChunk(source: string, relPath: string, chunkIndex: number): ChunkReadResult | null;
    readContext(source: string, relPath: string, chunkIndex: number, before?: number, after?: number): ChunkContextResult | null;
}
//# sourceMappingURL=service.d.ts.map