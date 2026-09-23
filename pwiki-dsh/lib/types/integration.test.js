import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PwikiService } from "./service.js";
import { registerPwikiRpc } from "./rpc.js";
function fixture() {
    const home = mkdtempSync(join(tmpdir(), "pwiki-dsh-home-"));
    const source = mkdtempSync(join(tmpdir(), "pwiki-dsh-source-"));
    const write = (relPath, content) => {
        const path = join(source, relPath);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, "utf8");
    };
    write("README.md", "# Readme\n\nPwiki bridge integration token");
    write("docs/api.md", "# API\n\nScoped source token");
    return { home, source, cleanup: () => { rmSync(home, { recursive: true, force: true }); rmSync(source, { recursive: true, force: true }); } };
}
describe("pwiki-dsh real service integration", () => {
    it("loads, lists, searches, and reads within a source scope", async () => {
        const f = fixture();
        const service = new PwikiService({ basePath: f.home, maxResults: 10 });
        try {
            expect(service.engine.addSource(f.source)).toBe(true);
            expect(await service.engine.loadSource(f.source)).toBe(2);
            const source = service.listSources()[0];
            expect(source.fileCount).toBe(2);
            expect(service.listFiles(source.id).items.map(item => item.relPath)).toEqual(["docs", "README.md"]);
            expect(service.listFiles(source.id, "docs").items[0]?.relPath).toBe("docs/api.md");
            const results = await service.search({ query: "bridge integration", mode: "keyword", source: source.id });
            expect(results.results[0]?.relPath).toBe("README.md");
            expect(service.readEntry(source.id, "README.md")?.content).toContain("bridge integration");
            expect(() => service.readEntry(source.id, "../README.md")).toThrow("relPath must stay inside the source");
        }
        finally {
            await service.engine.dispose();
            f.cleanup();
        }
    });
    it("registers every browser RPC and disposes handlers", async () => {
        const f = fixture();
        const service = new PwikiService({ basePath: f.home });
        const handlers = new Map();
        const removed = [];
        const dispose = registerPwikiRpc({
            handle(method, handler) { handlers.set(method, handler); return () => { handlers.delete(method); removed.push(method); }; },
        }, service);
        try {
            expect([...handlers.keys()]).toEqual([
                "pwiki.status", "pwiki.sources", "pwiki.files", "pwiki.search", "pwiki.entry", "pwiki.chunk", "pwiki.context",
            ]);
            expect(await handlers.get("pwiki.status")(undefined)).toMatchObject({ files: 0 });
        }
        finally {
            dispose();
            await service.engine.dispose();
            expect(removed).toHaveLength(7);
            f.cleanup();
        }
    });
});
