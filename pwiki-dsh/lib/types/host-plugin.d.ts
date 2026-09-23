import type { Context } from '@deepseek-ai/cordis';
import type { PwikiDshConfig } from './types.js';
export declare const name = "pwiki-dsh";
export declare const inject: string[];
export interface Config extends PwikiDshConfig {
}
/** Static Host package entry. PwikiGateway owns the Service and Typert Remote face. */
export declare function apply(ctx: Context, config?: PwikiDshConfig): void;
//# sourceMappingURL=host-plugin.d.ts.map