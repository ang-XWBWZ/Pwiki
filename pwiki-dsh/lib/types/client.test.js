import { describe, expect, it } from 'vitest';
import { PwikiBrowserController } from './client.js';
const ok = (value) => ({ ok: true, value });
describe('PwikiBrowserController', () => {
    it('opens the first source and loads its root files through Remote', async () => {
        const calls = [];
        const controller = new PwikiBrowserController({
            sources: async () => { calls.push('sources'); return ok([{ id: 'docs', name: 'Docs', fileCount: 1 }]); },
            status: async () => { calls.push('status'); return ok({ files: 1 }); },
            files: async () => { calls.push('files'); return ok({ sourceId: 'docs', pathPrefix: '', items: [], total: 0, truncated: false }); },
            search: async () => ok({ query: '', mode: 'keyword', results: [], total: 0, status: { files: 0, semantic: false, embeddings: 0 } }),
            entry: async () => ok(null),
        });
        await controller.open();
        expect(controller.getState()).toMatchObject({ status: 'ready', sourceId: 'docs', pathPrefix: '' });
        expect(calls).toEqual(['sources', 'status', 'files']);
    });
    it('normalizes directory prefixes and clears stale selection', async () => {
        let requested;
        const controller = new PwikiBrowserController({
            sources: async () => ok([]), status: async () => ok({}),
            files: async (source, pathPrefix) => { requested = { source, pathPrefix }; return ok({ sourceId: source, pathPrefix: pathPrefix ?? '', items: [], total: 0, truncated: false }); },
            search: async () => ok({ query: '', mode: 'keyword', results: [], total: 0, status: { files: 0, semantic: false, embeddings: 0 } }), entry: async () => ok(null),
        });
        await controller.selectSource('docs');
        await controller.openDirectory('/api/v1/');
        expect(requested).toEqual({ source: 'docs', pathPrefix: 'api/v1' });
        expect(controller.getState().entry).toBeUndefined();
    });
});
