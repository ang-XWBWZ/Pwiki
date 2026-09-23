import { PwikiGateway } from './remote.js';
import { registerPwikiConnectionRpc } from './rpc.js';
export const name = 'pwiki-dsh';
export const inject = ['tools', 'connection'];
/** Static Host package entry. PwikiGateway owns the Service and Typert Remote face. */
export function apply(ctx, config = {}) {
    const gateway = new PwikiGateway(ctx, config);
    const disposeRpc = registerPwikiConnectionRpc(ctx.connection, gateway.service);
    ctx.effect(() => disposeRpc, 'pwiki-dsh: connection RPC');
}
