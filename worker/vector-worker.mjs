#!/usr/bin/env node
// Fixed, local-only vector stage used by the trusted queue runner.
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, statSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { WikiEngine, generateEmbeddings, getEmbeddings, getModelSource, withWorkspaceWrite } from "@llangtop/pwiki-core";

const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const name = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/u);
const absolute = z.string().refine(isAbsolute);
const artifacts = ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"];
const spec = z.object({
  domain: name, sourcePath: absolute, dataDir: absolute, modelDir: absolute,
  modelId: name, dimension: z.number().int().min(8).max(4096),
  maxTokens: z.number().int().min(16).max(8192),
  artifacts: z.object(Object.fromEntries(artifacts.map(rel => [rel, sha]))).strict(),
}).strict();

const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
function inside(parent, child) {
  const suffix = relative(parent, child);
  return !!suffix && !suffix.startsWith(".." + sep) && suffix !== ".." && !isAbsolute(suffix);
}
async function fileHash(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
function docHash(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error("Unsafe Markdown artifact.");
  return checksum(readFileSync(path));
}

async function run() {
  const { values } = parseArgs({
    options: Object.fromEntries(["config", "domain", "document-id", "markdown", "sha256"].map(k => [k, { type: "string" }])),
  });
  const args = z.object({
    config: absolute, domain: name, "document-id": name, markdown: absolute, sha256: sha,
  }).strict().parse(values);
  const configurationStat = statSync(args.config);
  if (!configurationStat.isFile() || configurationStat.size > 128 * 1024 ||
      (process.platform !== "win32" && configurationStat.mode & 0o077)) {
    throw new Error("Vector policy must be a small owner-only JSON file.");
  }
  const config = spec.parse(JSON.parse(readFileSync(args.config, "utf8")));
  if (config.domain !== args.domain) throw new Error("Vector policy domain mismatch.");
  const [source, models] = await Promise.all([realpath(config.sourcePath), realpath(config.modelDir)]);
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  const dataDir = await realpath(config.dataDir);
  for (const [a, b] of [[source, dataDir], [source, models], [models, dataDir]]) {
    if (a === b || inside(a, b) || inside(b, a)) throw new Error("Keep source, model and vector state directories separate.");
  }
  const leaf = args["document-id"] + ".md";
  const markdown = join(source, leaf);
  if (args.markdown !== join(config.sourcePath, leaf) || await realpath(args.markdown) !== markdown ||
      dirname(markdown) !== source || docHash(markdown) !== args.sha256) {
    throw new Error("Markdown path or revision does not match the queued document.");
  }
  for (const rel of artifacts) {
    const path = join(models, rel);
    const resolved = await realpath(path);
    if (resolved !== path || !inside(models, resolved) || !lstatSync(resolved).isFile() ||
        await fileHash(resolved) !== config.artifacts[rel]) {
      throw new Error("Local embedding artifact fingerprint does not match its policy.");
    }
  }

  const { env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.useFSCache = false;
  // No remote fallback even if an optional artifact is missing.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, ...rest) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    if (typeof url === "string" && /^https?:/iu.test(url)) return Promise.reject(new Error("Vector worker is offline."));
    return originalFetch(input, ...rest);
  };
  const version = checksum(Buffer.from(artifacts.map(rel => config.artifacts[rel]).join("\n"))).slice(0, 16);
  const modelId = config.modelId + "-" + version;
  const engine = new WikiEngine({ basePath: dataDir });
  try {
    const sourceId = await withWorkspaceWrite(() => {
      if (!engine.sources.length) engine.addSource(source);
      const sources = engine.sourceRefs;
      if (sources.length !== 1 || sources[0].path !== source) throw new Error("Vector workspace must contain exactly its authorized source.");
      engine.registerEmbeddingModel({
        id: modelId, path: models, dim: config.dimension, maxTokens: config.maxTokens,
        pooling: "mean", dtype: "q8",
      });
      return sources[0].id;
    });
    await engine.refreshSource(sourceId, { keywordOnly: true });
    const result = await withWorkspaceWrite(async () => {
      const loaded = await engine.enableSemantic(modelId);
      if (!loaded.ok || !getModelSource().startsWith("local")) throw new Error("Local vector model could not be initialized.");
      const entry = engine.readEntry(leaf, sourceId)?.entry;
      if (!entry || docHash(markdown) !== args.sha256) throw new Error("Queued Markdown changed during indexing.");
      const generated = await generateEmbeddings(source, [entry], sourceId,
        rel => rel === leaf && docHash(markdown) === args.sha256);
      const vectors = getEmbeddings(sourceId);
      const count = Object.entries(vectors).filter(([key, vector]) =>
        key.startsWith(leaf + "###") && vector.length === config.dimension && vector.every(Number.isFinite)).length;
      if (!count || !engine.readChunk(leaf, 0, sourceId) || docHash(markdown) !== args.sha256) {
        throw new Error("No current vector artifact was verified.");
      }
      return { domain: config.domain, document_id: args["document-id"], indexed: true, source_id: sourceId,
        model_id: modelId, dimension: config.dimension, vectors: count, newly_generated: generated,
        markdown_sha256: args.sha256 };
    });
    console.log(JSON.stringify(result));
  } finally {
    globalThis.fetch = originalFetch;
    await engine.dispose();
  }
}

run().catch(error => {
  console.error("Vector stage failed:", error instanceof Error ? error.message : "unexpected error");
  process.exitCode = 2;
});
