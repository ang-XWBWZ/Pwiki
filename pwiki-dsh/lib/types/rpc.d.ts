import type { PwikiService } from "./service.js";
interface HostConnectionHandle {
    readonly rpc: {
        handle(channel: string, handler: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<PwikiRpcResult>, options: {
            authority: 'trusted-host' | 'loopback';
        }): () => Promise<void>;
    };
}
interface PwikiRpcResult {
    readonly ok: boolean;
    readonly value?: unknown;
    readonly error?: {
        readonly code: string;
        readonly message: string;
        readonly details?: object;
    };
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
export declare function registerPwikiConnectionRpc(connection: HostConnectionHandle, service: PwikiService): () => Promise<void>;
export declare const PWIKI_RPC_METHODS: readonly ["pwiki.status", "pwiki.sources", "pwiki.files", "pwiki.search", "pwiki.entry", "pwiki.chunk", "pwiki.context"];
/** Register only JSON-shaped package-private calls for a DSH Client half. */
export declare function registerPwikiRpc(harness: PwikiRpcHarness, service: PwikiService): () => void;
export {};
//# sourceMappingURL=rpc.d.ts.map