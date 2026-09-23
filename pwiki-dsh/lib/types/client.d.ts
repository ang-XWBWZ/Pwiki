import type { PwikiEntry, PwikiFilePage, PwikiSearchRequest, PwikiSearchResult, PwikiSource } from './types.js';
export interface PwikiRemote {
    status(): Promise<RemoteEnvelope<unknown>>;
    sources(): Promise<RemoteEnvelope<PwikiSource[]>>;
    files(source: string, pathPrefix?: string, limit?: number): Promise<RemoteEnvelope<PwikiFilePage>>;
    search(request: PwikiSearchRequest): Promise<RemoteEnvelope<PwikiSearchResult>>;
    entry(source: string, relPath: string): Promise<RemoteEnvelope<PwikiEntry | null>>;
}
/** Adapt DSH's ordinary Client Connection RPC to the Pwiki browser contract. */
export declare function createPwikiRemote(connection: {
    rpc: {
        call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>;
    };
}): PwikiRemote;
export interface RemoteEnvelope<T> {
    ok: boolean;
    value?: T;
    error?: {
        code: string;
        message: string;
    };
}
export interface PwikiBrowserState {
    status: 'idle' | 'loading' | 'ready' | 'error';
    sourceId?: string | undefined;
    pathPrefix: string;
    sources: PwikiSource[];
    files?: PwikiFilePage | undefined;
    entry?: PwikiEntry | null | undefined;
    search?: PwikiSearchResult | undefined;
    error?: string | undefined;
}
export type PwikiStateListener = (state: PwikiBrowserState) => void;
/** Browser controller backed by the generated DSH Remote namespace. */
export declare class PwikiBrowserController {
    private readonly remote;
    private state;
    private readonly listeners;
    private generation;
    constructor(remote: PwikiRemote);
    getState(): PwikiBrowserState;
    subscribe(listener: PwikiStateListener): () => void;
    open(): Promise<void>;
    selectSource(sourceId: string): Promise<void>;
    openDirectory(pathPrefix: string): Promise<void>;
    openEntry(relPath: string): Promise<void>;
    search(query: string, mode?: PwikiSearchRequest['mode']): Promise<void>;
    dispose(): void;
    private loadFiles;
    private unwrap;
    private update;
    private fail;
}
//# sourceMappingURL=client.d.ts.map