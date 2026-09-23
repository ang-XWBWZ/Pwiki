import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WikiEngine } from "../../WikiEngine.js";
import { closeBm25Databases } from "../bm25.js";
import { clearAll } from "../content-cache.js";

const tempRoots: string[] = [];

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `pwiki-${label}-`));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  closeBm25Databases();
  clearAll();
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("dedicated knowledge area files", () => {
  it("creates, replaces, reads, and lists nested area files without indexing them", async () => {
    const home = tempDir("area-home");
    const engine = new WikiEngine({ basePath: home });
    const content = "# AMI / DLMS\n\n## Content map\n\n- protocol\n- evidence\n";

    const written = engine.writeKnowledgeArea("ami/dlms", content);

    expect(written.id).toBe("ami/dlms");
    expect(written.relPath).toBe("ami/dlms.md");
    expect(written.content).toBe(content);
    expect(written.bytes).toBe(Buffer.byteLength(content, "utf-8"));
    expect(written.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(home, "areas", "ami", "dlms.md"), "utf-8")).toBe(content);
    expect(engine.readKnowledgeArea("ami/dlms.md")?.content).toBe(content);
    expect(engine.listKnowledgeAreas()).toEqual([
      expect.objectContaining({ id: "ami/dlms", relPath: "ami/dlms.md" }),
    ]);
    expect(engine.sources).toEqual([]);
    expect(engine.status().files).toBe(0);

    const replacement = "# Updated\n\nSPECIAL_KNOWLEDGE";
    expect(engine.writeKnowledgeArea("ami/dlms", replacement).content).toBe(replacement);
    expect(engine.readKnowledgeArea("ami/dlms")?.content).toBe(replacement);
    await engine.dispose();
  });

  it("rejects traversal and symlinked parent paths", async () => {
    const home = tempDir("area-boundary-home");
    const outside = tempDir("area-boundary-outside");
    const engine = new WikiEngine({ basePath: home });

    expect(() => engine.writeKnowledgeArea("../outside", "nope")).toThrow();
    expect(() => engine.writeKnowledgeArea("/absolute", "nope")).toThrow();
    expect(existsSync(join(outside, "outside.md"))).toBe(false);

    mkdirSync(join(home, "areas"), { recursive: true });
    writeFileSync(join(outside, "secret.md"), "secret", "utf-8");
    symlinkSync(outside, join(home, "areas", "linked"), "dir");
    expect(() => engine.readKnowledgeArea("linked/secret")).toThrow();
    expect(() => engine.writeKnowledgeArea("linked/new", "nope")).toThrow();
    expect(existsSync(join(outside, "new.md"))).toBe(false);

    await engine.dispose();
  });
});
