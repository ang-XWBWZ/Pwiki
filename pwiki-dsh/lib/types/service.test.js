import { describe, expect, it } from "vitest";
import { PwikiService } from "./service.js";
describe("PwikiService file browser DTO", () => {
    it("reports an unknown source explicitly", () => {
        const service = new PwikiService({ basePath: "/tmp/pwiki-dsh-test", maxResults: 2 });
        expect(() => service.listFiles("missing")).toThrow("source was not found");
    });
    it("bounds content reads", () => {
        const service = new PwikiService({ basePath: "/tmp/pwiki-dsh-test", maxContentChars: 5 });
        expect(service.readEntry("missing", "a.md")).toBeNull();
    });
});
