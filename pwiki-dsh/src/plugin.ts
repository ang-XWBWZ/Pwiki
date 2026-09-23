import type { Context } from '@deepseek-ai/cordis';
import { PwikiGateway } from './remote.js';
import type { PwikiDshConfig } from './types.js';

export { PwikiService } from './service.js';
export { PwikiGateway } from './remote.js';
export { registerPwikiRpc, PWIKI_RPC_METHODS } from './rpc.js';
export type { PwikiRpcHarness } from './rpc.js';

/** Backward-compatible static plugin factory; new DSH composition uses host-plugin.ts. */
export function applyPwikiDsh(ctx: Context, config: PwikiDshConfig = {}) {
  return new PwikiGateway(ctx, config).service;
}

export function plugin(config: PwikiDshConfig = {}) {
  return {
    name: 'pwiki-dsh',
    inject: ['tools'],
    apply(ctx: Context) { applyPwikiDsh(ctx, config); },
  };
}
