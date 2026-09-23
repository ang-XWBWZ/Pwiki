import { errorJson } from "./errors.js";
/** Register Pwiki on DSH's ordinary Host Connection channel. */
export function registerPwikiConnectionRpc(connection, service) {
    return connection.rpc.handle('/pwiki', async (endpoint, payload, signal) => {
        try {
            const args = payload && typeof payload === 'object' && 'args' in payload
                ? payload.args
                : payload;
            return await dispatchPwikiRpc(endpoint, args, signal, service);
        }
        catch (error) {
            const failure = errorJson(error);
            return { ok: false, error: { ...failure, details: {} } };
        }
    }, { authority: 'trusted-host' });
}
async function dispatchPwikiRpc(endpoint, args, signal, service) {
    if (signal.aborted)
        return { ok: false, error: { code: 'cancelled', message: 'Pwiki request was cancelled', details: {} } };
    switch (endpoint) {
        case 'status': return { ok: true, value: service.status() };
        case 'sources': return { ok: true, value: service.listSources() };
        case 'files': return { ok: true, value: service.listFiles(asObject(args).source, asObject(args).pathPrefix, asObject(args).limit) };
        case 'search': return { ok: true, value: await service.search(asObject(args)) };
        case 'entry': return { ok: true, value: service.readEntry(asObject(args).source, asObject(args).relPath) };
        case 'chunk': return { ok: true, value: service.readChunk(asObject(args).source, asObject(args).relPath, asObject(args).chunkIndex) };
        case 'context': return { ok: true, value: service.readContext(asObject(args).source, asObject(args).relPath, asObject(args).chunkIndex, asObject(args).before, asObject(args).after) };
        default: return { ok: false, error: { code: 'bad-request', message: `Unknown Pwiki endpoint: ${endpoint}`, details: {} } };
    }
}
function asObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Pwiki RPC args must be an object');
    return value;
}
export const PWIKI_RPC_METHODS = [
    "pwiki.status",
    "pwiki.sources",
    "pwiki.files",
    "pwiki.search",
    "pwiki.entry",
    "pwiki.chunk",
    "pwiki.context",
];
/** Register only JSON-shaped package-private calls for a DSH Client half. */
export function registerPwikiRpc(harness, service) {
    const safe = (handler) => async (args) => {
        try {
            return await handler(args);
        }
        catch (error) {
            return { ok: false, error: errorJson(error) };
        }
    };
    const disposers = [
        harness.handle("pwiki.status", safe(() => service.status())),
        harness.handle("pwiki.sources", safe(() => service.listSources())),
        harness.handle("pwiki.files", safe((args) => service.listFiles(args.source, args.pathPrefix, args.limit))),
        harness.handle("pwiki.search", safe((args) => service.search(args))),
        harness.handle("pwiki.entry", safe((args) => service.readEntry(args.source, args.relPath))),
        harness.handle("pwiki.chunk", safe((args) => service.readChunk(args.source, args.relPath, args.chunkIndex))),
        harness.handle("pwiki.context", safe((args) => service.readContext(args.source, args.relPath, args.chunkIndex, args.before, args.after))),
    ];
    return () => { for (const dispose of disposers)
        dispose(); };
}
