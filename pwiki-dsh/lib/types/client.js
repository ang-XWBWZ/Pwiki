/** Adapt DSH's ordinary Client Connection RPC to the Pwiki browser contract. */
export function createPwikiRemote(connection) {
    const call = async (endpoint, args) => {
        const result = await connection.rpc.call('/pwiki', endpoint, args);
        return result;
    };
    return {
        status: () => call('status', {}),
        sources: () => call('sources', {}),
        files: (source, pathPrefix, limit) => call('files', { source, ...(pathPrefix === undefined ? {} : { pathPrefix }), ...(limit === undefined ? {} : { limit }) }),
        search: request => call('search', request),
        entry: (source, relPath) => call('entry', { source, relPath }),
    };
}
const initialState = () => ({ status: 'idle', pathPrefix: '', sources: [] });
/** Browser controller backed by the generated DSH Remote namespace. */
export class PwikiBrowserController {
    remote;
    state = initialState();
    listeners = new Set();
    generation = 0;
    constructor(remote) {
        this.remote = remote;
    }
    getState() { return this.state; }
    subscribe(listener) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener); }
    async open() {
        const generation = ++this.generation;
        this.update({ status: 'loading', error: undefined });
        try {
            const [sourcesResult, statusResult] = await Promise.all([this.remote.sources(), this.remote.status()]);
            void statusResult;
            const sources = this.unwrap(sourcesResult);
            if (generation !== this.generation)
                return;
            const sourceId = this.state.sourceId && sources.some(source => source.id === this.state.sourceId) ? this.state.sourceId : sources[0]?.id;
            this.update({ status: 'ready', sources, sourceId, pathPrefix: '', files: undefined, entry: undefined, search: undefined });
            if (sourceId)
                await this.loadFiles(sourceId, '');
        }
        catch (error) {
            if (generation === this.generation)
                this.fail(error);
        }
    }
    async selectSource(sourceId) { await this.loadFiles(sourceId, ''); }
    async openDirectory(pathPrefix) { if (this.state.sourceId)
        await this.loadFiles(this.state.sourceId, normalizePrefix(pathPrefix)); }
    async openEntry(relPath) {
        if (!this.state.sourceId)
            return;
        const generation = ++this.generation;
        this.update({ status: 'loading', entry: undefined, error: undefined });
        try {
            const entry = this.unwrap(await this.remote.entry(this.state.sourceId, relPath));
            if (generation === this.generation)
                this.update({ status: 'ready', entry });
        }
        catch (error) {
            if (generation === this.generation)
                this.fail(error);
        }
    }
    async search(query, mode = 'hybrid') {
        if (!this.state.sourceId || query.trim() === '')
            return;
        const generation = ++this.generation;
        this.update({ status: 'loading', error: undefined });
        try {
            const result = this.unwrap(await this.remote.search({ query, mode, source: this.state.sourceId, ...(this.state.pathPrefix ? { pathPrefix: this.state.pathPrefix } : {}) }));
            if (generation === this.generation)
                this.update({ status: 'ready', search: result });
        }
        catch (error) {
            if (generation === this.generation)
                this.fail(error);
        }
    }
    dispose() { this.generation++; this.listeners.clear(); }
    async loadFiles(sourceId, pathPrefix) {
        const generation = ++this.generation;
        this.update({ status: 'loading', sourceId, pathPrefix, files: undefined, entry: undefined, search: undefined, error: undefined });
        try {
            const files = this.unwrap(await this.remote.files(sourceId, pathPrefix));
            if (generation === this.generation)
                this.update({ status: 'ready', files });
        }
        catch (error) {
            if (generation === this.generation)
                this.fail(error);
        }
    }
    unwrap(result) { if (!result.ok)
        throw new Error(result.error?.message ?? 'Pwiki Remote request failed'); return result.value; }
    update(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners)
        listener(this.state); }
    fail(error) { this.update({ status: 'error', error: error instanceof Error ? error.message : String(error) }); }
}
function normalizePrefix(value) { return value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''); }
