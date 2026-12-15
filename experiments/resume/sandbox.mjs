import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const documents = ["", "api/", "cli/", "core/", "mcp/", "webpage/"].map(dir => dir + "README.md");

// Run in a standalone process. Never register the checkout in the user's WIKI_HOME.
export async function sandbox(run, modelsDirectory, original = false) {
  const root = mkdtempSync(join(tmpdir(), "pwiki-resume-"));
  const source = join(root, "pwiki");
  const previous = { WIKI_HOME: process.env.WIKI_HOME, WIKI_MODELS_DIR: process.env.WIKI_MODELS_DIR };
  // Core initializes its model selection on import.
  process.env.WIKI_HOME = join(root, "wiki");
  process.env.WIKI_MODELS_DIR = modelsDirectory ? resolve(modelsDirectory) : join(root, "models");
  let close;
  try {
    const { WikiEngine, getEmbeddings, analyzerStatus } = await import("../../core/dist/index.js");
    close = (await import("../../core/dist/lib/bm25.js")).closeBm25Databases;
    for (const path of documents) {
      mkdirSync(dirname(join(source, path)), { recursive: true });
      if (original) {
        const bytes = execFileSync("git", ["show", "ba9956d:" + path], { cwd: new URL("../../", import.meta.url) });
        writeFileSync(join(source, path), bytes);
      } else {
        copyFileSync(new URL("../../" + path, import.meta.url), join(source, path));
      }
    }
    const engine = new WikiEngine({ basePath: process.env.WIKI_HOME });
    if (engine.sources.length) throw new Error("Expected an empty temporary wiki home");
    if (!engine.addSource(source)) throw new Error("Could not register the temporary source");
    const selected = engine.sourceRefs.find(ref => ref.path === resolve(source));
    if (!selected) throw new Error("Temporary source not found");
    if (await engine.loadSource(source) !== documents.length) throw new Error("Incomplete demo corpus");
    if (modelsDirectory) {
      const { env } = await import("@huggingface/transformers");
      env.allowRemoteModels = false;
      const enabled = await engine.enableSemantic("bge-base-zh-v1.5");
      if (!enabled.ok) throw new Error(enabled.msg);
      const { embedded } = await engine.generateEmbeddings(source);
      const vectors = getEmbeddings(selected.id);
      if (!embedded || documents.some(path => !vectors[path + "###0"]?.length)) {
        throw new Error("Incomplete embedding coverage");
      }
      console.log(enabled.msg, "Embedded chunks:", embedded);
    }
    return await run(engine, selected, analyzerStatus().active);
  } finally {
    close?.();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}
