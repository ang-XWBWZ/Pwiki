import type { PwikiService } from "./service.js";
import { errorJson } from "./errors.js";
import type { Context } from '@deepseek-ai/cordis';

interface HostConnectionHandle {
  readonly rpc: {
    handle(channel: string, handler: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<PwikiRpcResult>, options: { authority: 'trusted-host' | 'loopback' }): () => Promise<void>;
  };
}
interface PwikiRpcResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: { readonly code: string; readonly message: string; readonly details?: object };
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    connection: HostConnectionHandle;
  }
}

export interface PwikiRpcHarness {
  handle(method: string, handler: (args: any) => any): () => void;
}

/** Register Pwiki on DSH's ordinary Host Connection channel. */
export function registerPwikiConnectionRpc(connection: HostConnectionHandle, service: PwikiService): () => Promise<void> {
  return connection.rpc.handle('/pwiki', async (endpoint, payload, signal) => {
    try {
      const args = payload && typeof payload === 'object' && 'args' in payload
        ? (payload as { args: unknown }).args
        : payload;
      return await dispatchPwikiRpc(endpoint, args, signal, service);
    } catch (error) {
      const failure = errorJson(error);
      return { ok: false, error: { ...failure, details: {} } };
    }
  }, { authority: 'trusted-host' });
}

async function dispatchPwikiRpc(endpoint: string, args: unknown, signal: AbortSignal, service: PwikiService): Promise<PwikiRpcResult> {
  if (signal.aborted) return { ok: false, error: { code: 'cancelled', message: 'Pwiki request was cancelled', details: {} } };
  switch (endpoint) {
    case 'status': return { ok: true, value: service.status() };
    case 'sources': return { ok: true, value: service.listSources() };
    case 'files': return { ok: true, value: service.listFiles(asObject(args).source as string, asObject(args).pathPrefix as string | undefined, asObject(args).limit as number | undefined) };
    case 'search': return { ok: true, value: await service.search(asObject(args) as never) };
    case 'entry': return { ok: true, value: service.readEntry(asObject(args).source as string, asObject(args).relPath as string) };
    case 'chunk': return { ok: true, value: service.readChunk(asObject(args).source as string, asObject(args).relPath as string, asObject(args).chunkIndex as number) };
    case 'context': return { ok: true, value: service.readContext(asObject(args).source as string, asObject(args).relPath as string, asObject(args).chunkIndex as number, asObject(args).before as number | undefined, asObject(args).after as number | undefined) };
    default: return { ok: false, error: { code: 'bad-request', message: `Unknown Pwiki endpoint: ${endpoint}`, details: {} } };
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Pwiki RPC args must be an object');
  return value as Record<string, unknown>;
}

export const PWIKI_RPC_METHODS = [
  "pwiki.status",
  "pwiki.sources",
  "pwiki.files",
  "pwiki.search",
  "pwiki.entry",
  "pwiki.chunk",
  "pwiki.context",
] as const;

/** Register only JSON-shaped package-private calls for a DSH Client half. */
export function registerPwikiRpc(harness: PwikiRpcHarness, service: PwikiService): () => void {
  const safe = <T>(handler: (args: any) => T | Promise<T>) => async (args: any) => {
    try { return await handler(args); } catch (error) { return { ok: false, error: errorJson(error) }; }
  };
  const disposers = [
    harness.handle("pwiki.status", safe(() => service.status())),
    harness.handle("pwiki.sources", safe(() => service.listSources())),
    harness.handle("pwiki.files", safe((args: { source: string; pathPrefix?: string; limit?: number }) =>
      service.listFiles(args.source, args.pathPrefix, args.limit))),
    harness.handle("pwiki.search", safe((args: any) => service.search(args))),
    harness.handle("pwiki.entry", safe((args: { source: string; relPath: string }) =>
      service.readEntry(args.source, args.relPath))),
    harness.handle("pwiki.chunk", safe((args: { source: string; relPath: string; chunkIndex: number }) =>
      service.readChunk(args.source, args.relPath, args.chunkIndex))),
    harness.handle("pwiki.context", safe((args: { source: string; relPath: string; chunkIndex: number; before?: number; after?: number }) =>
      service.readContext(args.source, args.relPath, args.chunkIndex, args.before, args.after))),
  ];
  return () => { for (const dispose of disposers) dispose(); };
}
