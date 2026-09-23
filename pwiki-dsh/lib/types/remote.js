import { PwikiService } from './service.js';
import { registerPwikiTools } from './tools.js';
/** Host-owned Pwiki service for the ordinary independent-plugin path. */
// This file is intentionally kept free of Typert Remote decorators.
export class PwikiGateway {
    service;
    constructor(ctx, config = {}) {
        this.service = new PwikiService(config);
        const disposeService = ctx.provide('pwiki', this.service);
        registerPwikiTools(ctx, this.service, config);
        ctx.effect(() => async () => {
            disposeService();
            await this.service.engine.dispose();
        }, 'pwiki-dsh: dispose');
    }
}
export default PwikiGateway;
