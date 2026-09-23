import { PwikiGateway } from './remote.js';
export { PwikiService } from './service.js';
export { PwikiGateway } from './remote.js';
export { registerPwikiRpc, PWIKI_RPC_METHODS } from './rpc.js';
/** Backward-compatible static plugin factory; new DSH composition uses host-plugin.ts. */
export function applyPwikiDsh(ctx, config = {}) {
    return new PwikiGateway(ctx, config).service;
}
export function plugin(config = {}) {
    return {
        name: 'pwiki-dsh',
        inject: ['tools'],
        apply(ctx) { applyPwikiDsh(ctx, config); },
    };
}
