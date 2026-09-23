import type {
  PwikiEntry, PwikiFilePage, PwikiSearchRequest, PwikiSearchResult, PwikiSource,
} from './types.js';

export interface PwikiRemote {
  status(): Promise<RemoteEnvelope<unknown>>;
  sources(): Promise<RemoteEnvelope<PwikiSource[]>>;
  files(source: string, pathPrefix?: string, limit?: number): Promise<RemoteEnvelope<PwikiFilePage>>;
  search(request: PwikiSearchRequest): Promise<RemoteEnvelope<PwikiSearchResult>>;
  entry(source: string, relPath: string): Promise<RemoteEnvelope<PwikiEntry | null>>;
}

/** Adapt DSH's ordinary Client Connection RPC to the Pwiki browser contract. */
export function createPwikiRemote(connection: { rpc: { call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown> } }): PwikiRemote {
  const call = async <T>(endpoint: string, args: unknown): Promise<RemoteEnvelope<T>> => {
    const result = await connection.rpc.call('/pwiki', endpoint, args);
    return result as RemoteEnvelope<T>;
  };
  return {
    status: () => call('status', {}),
    sources: () => call('sources', {}),
    files: (source, pathPrefix, limit) => call('files', { source, ...(pathPrefix === undefined ? {} : { pathPrefix }), ...(limit === undefined ? {} : { limit }) }),
    search: request => call('search', request),
    entry: (source, relPath) => call('entry', { source, relPath }),
  };
}
export interface RemoteEnvelope<T> { ok: boolean; value?: T; error?: { code: string; message: string } }

export interface PwikiBrowserState {
  status: 'idle' | 'loading' | 'ready' | 'error'; sourceId?: string | undefined; pathPrefix: string; sources: PwikiSource[];
  files?: PwikiFilePage | undefined; entry?: PwikiEntry | null | undefined; search?: PwikiSearchResult | undefined; error?: string | undefined;
}
export type PwikiStateListener = (state: PwikiBrowserState) => void;
const initialState = (): PwikiBrowserState => ({ status: 'idle', pathPrefix: '', sources: [] });

/** Browser controller backed by the generated DSH Remote namespace. */
export class PwikiBrowserController {
  private state = initialState();
  private readonly listeners = new Set<PwikiStateListener>();
  private generation = 0;
  constructor(private readonly remote: PwikiRemote) {}
  getState(): PwikiBrowserState { return this.state; }
  subscribe(listener: PwikiStateListener): () => void { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener); }
  async open(): Promise<void> {
    const generation = ++this.generation; this.update({ status: 'loading', error: undefined });
    try {
      const [sourcesResult, statusResult] = await Promise.all([this.remote.sources(), this.remote.status()]);
      void statusResult;
      const sources = this.unwrap(sourcesResult);
      if (generation !== this.generation) return;
      const sourceId = this.state.sourceId && sources.some(source => source.id === this.state.sourceId) ? this.state.sourceId : sources[0]?.id;
      this.update({ status: 'ready', sources, sourceId, pathPrefix: '', files: undefined, entry: undefined, search: undefined });
      if (sourceId) await this.loadFiles(sourceId, '');
    } catch (error) { if (generation === this.generation) this.fail(error); }
  }
  async selectSource(sourceId: string): Promise<void> { await this.loadFiles(sourceId, ''); }
  async openDirectory(pathPrefix: string): Promise<void> { if (this.state.sourceId) await this.loadFiles(this.state.sourceId, normalizePrefix(pathPrefix)); }
  async openEntry(relPath: string): Promise<void> {
    if (!this.state.sourceId) return; const generation = ++this.generation;
    this.update({ status: 'loading', entry: undefined, error: undefined });
    try { const entry = this.unwrap(await this.remote.entry(this.state.sourceId, relPath)); if (generation === this.generation) this.update({ status: 'ready', entry }); }
    catch (error) { if (generation === this.generation) this.fail(error); }
  }
  async search(query: string, mode: PwikiSearchRequest['mode'] = 'hybrid'): Promise<void> {
    if (!this.state.sourceId || query.trim() === '') return; const generation = ++this.generation;
    this.update({ status: 'loading', error: undefined });
    try { const result = this.unwrap(await this.remote.search({ query, mode, source: this.state.sourceId, ...(this.state.pathPrefix ? { pathPrefix: this.state.pathPrefix } : {}) })); if (generation === this.generation) this.update({ status: 'ready', search: result }); }
    catch (error) { if (generation === this.generation) this.fail(error); }
  }
  dispose(): void { this.generation++; this.listeners.clear(); }
  private async loadFiles(sourceId: string, pathPrefix: string): Promise<void> {
    const generation = ++this.generation; this.update({ status: 'loading', sourceId, pathPrefix, files: undefined, entry: undefined, search: undefined, error: undefined });
    try { const files = this.unwrap(await this.remote.files(sourceId, pathPrefix)); if (generation === this.generation) this.update({ status: 'ready', files }); }
    catch (error) { if (generation === this.generation) this.fail(error); }
  }
  private unwrap<T>(result: RemoteEnvelope<T>): T { if (!result.ok) throw new Error(result.error?.message ?? 'Pwiki Remote request failed'); return result.value as T; }
  private update(patch: Partial<PwikiBrowserState> & Record<string, unknown>): void { this.state = { ...this.state, ...patch } as PwikiBrowserState; for (const listener of this.listeners) listener(this.state); }
  private fail(error: unknown): void { this.update({ status: 'error', error: error instanceof Error ? error.message : String(error) }); }
}
function normalizePrefix(value: string): string { return value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''); }
