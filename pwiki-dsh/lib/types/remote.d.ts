import type { Context } from '@deepseek-ai/cordis';
import { PwikiService } from './service.js';
import type { PwikiDshConfig } from './types.js';
/** Host-owned Pwiki service for the ordinary independent-plugin path. */
export declare class PwikiGateway {
    readonly service: PwikiService;
    constructor(ctx: Context, config?: PwikiDshConfig);
}
export default PwikiGateway;
//# sourceMappingURL=remote.d.ts.map