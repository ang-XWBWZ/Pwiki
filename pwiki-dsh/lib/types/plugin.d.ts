import type { Context } from '@deepseek-ai/cordis';
import type { PwikiDshConfig } from './types.js';
export { PwikiService } from './service.js';
export { PwikiGateway } from './remote.js';
export { registerPwikiRpc, PWIKI_RPC_METHODS } from './rpc.js';
export type { PwikiRpcHarness } from './rpc.js';
/** Backward-compatible static plugin factory; new DSH composition uses host-plugin.ts. */
export declare function applyPwikiDsh(ctx: Context, config?: PwikiDshConfig): import("./service.js").PwikiService;
export declare function plugin(config?: PwikiDshConfig): {
    name: string;
    inject: string[];
    apply(ctx: Context): void;
};
//# sourceMappingURL=plugin.d.ts.map