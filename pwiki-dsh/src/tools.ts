import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import type { PwikiDshConfig } from './types.js';
import type { PwikiService } from './service.js';

const jsonOutput = {
  schema: { type: 'json' },
  render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
} as const;

/** Register model-facing read-only Pwiki tools against one service instance. */
export function registerPwikiTools(ctx: Context, service: PwikiService, config: PwikiDshConfig): void {
  const maxResults = Math.max(1, config.maxResults ?? 20);
  ctx.tools.register(defineTool({
    name: 'pwiki_status',
    description: 'Call this first. Inspect Pwiki sources and readiness before using other Pwiki tools; refresh semantic/hybrid indexes when needed.',
    parameters: {}, output: jsonOutput, execute: async () => service.status(),
  }));
  ctx.tools.register(defineTool({
    name: 'pwiki_list_files',
    description: 'Call pwiki_status first, then list Markdown files in a strict source-relative scope. Use sourceId plus relPath with pwiki_read next.',
    parameters: { source: { type: 'string', required: true }, pathPrefix: { type: 'string' }, limit: { type: 'number' } }, output: jsonOutput,
    execute: async (args: { source: string; pathPrefix?: string; limit?: number }) => service.listFiles(args.source, args.pathPrefix, Math.min(args.limit ?? maxResults, maxResults)),
  }));
  ctx.tools.register(defineTool({
    name: 'pwiki_search',
    description: 'Call pwiki_status first, then search mounted Pwiki knowledge. Default mode is hybrid; use returned sourceId and relPath with pwiki_read next.',
    parameters: { query: { type: 'string', required: true }, mode: { type: 'string', enum: ['keyword', 'semantic', 'hybrid'] }, source: { type: 'string' }, pathPrefix: { type: 'string' }, page: { type: 'number' }, limit: { type: 'number' } }, output: jsonOutput,
    execute: async (args: any) => service.search({ ...args, limit: Math.min(args.limit ?? maxResults, maxResults) }),
  }));
  ctx.tools.register(defineTool({
    name: 'pwiki_read',
    description: 'Read one indexed Markdown entry by exact sourceId and relPath. Call pwiki_search or pwiki_list_files first; next use pwiki_read_chunk for focused evidence.',
    parameters: { source: { type: 'string', required: true }, relPath: { type: 'string', required: true } }, output: jsonOutput,
    execute: async (args: { source: string; relPath: string }) => service.readEntry(args.source, args.relPath),
  }));
  ctx.tools.register(defineTool({
    name: 'pwiki_read_chunk',
    description: 'Read one focused indexed chunk using sourceId, relPath, and chunkIndex from pwiki_search. Next use pwiki_read_context for adjacent evidence.',
    parameters: { source: { type: 'string', required: true }, relPath: { type: 'string', required: true }, chunkIndex: { type: 'number', required: true } }, output: jsonOutput,
    execute: async (args: { source: string; relPath: string; chunkIndex: number }) => service.readChunk(args.source, args.relPath, args.chunkIndex),
  }));
  ctx.tools.register(defineTool({
    name: 'pwiki_read_context',
    description: 'Read a matched chunk and bounded neighbors. Use sourceId, relPath, and chunkIndex from pwiki_search; this is read-only.',
    parameters: { source: { type: 'string', required: true }, relPath: { type: 'string', required: true }, chunkIndex: { type: 'number', required: true }, before: { type: 'number' }, after: { type: 'number' } }, output: jsonOutput,
    execute: async (args: { source: string; relPath: string; chunkIndex: number; before?: number; after?: number }) => service.readContext(args.source, args.relPath, args.chunkIndex, args.before, args.after),
  }));
}
