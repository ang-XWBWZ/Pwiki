// embedder.ts — transformers.js 语义向量封装 (v1.0)
import { loadSemanticRuntime } from "./semantic-runtime.js";

import { existsSync, statSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { execSync } from "node:child_process";
import { modelsDir } from "../config.js";
import { getCurrentModel, findModel } from "./model-registry.js";
import type { ModelInfo } from "./model-registry.js";

export interface LocalModelInfo {
  path: string;
  variant: "fp32" | "q4" | "q8" | "none";
  onnxSize: number;
  otherSize: number;
}

let pipeline: any = null;
// Importing Core must not initialize the default home before --dir is parsed.
let currentModelId = "";
let initPromise: Promise<boolean> | null = null;
let initError: string | null = null;
let loadedVariant: string = "unknown";

function localModelDir(): string {
  const model = getCurrentModel();
  if (model.localPath) return model.localPath;
  const repo = model.hfRepo;
  const name = repo.split("/").pop() || repo;
  return join(modelsDir(), name);
}

function downloadableModelFileName(model: ModelInfo = getCurrentModel()): string {
  const names: Record<string, string> = {
    fp32: "model.onnx", fp16: "model_fp16.onnx",
    q4: "model_q4.onnx", q4f16: "model_q4f16.onnx",
    q8: "model_quantized.onnx", int8: "model_int8.onnx",
    uint8: "model_uint8.onnx", bnb4: "model_bnb4.onnx",
  };
  return model.dtype ? names[model.dtype] : "model_quantized.onnx";
}

function hasLocalModel(): boolean {
  const dir = localModelDir();
  if (!existsSync(dir)) return false;
  if (!existsSync(resolve(dir, "config.json"))) return false;
  if (!existsSync(resolve(dir, "onnx"))) return false;
  const onnxDir = resolve(dir, "onnx");
  const model = getCurrentModel();
  if (model.dtype) {
    return existsSync(resolve(onnxDir, downloadableModelFileName(model)));
  }
  return existsSync(resolve(onnxDir, "model.onnx"))
      || existsSync(resolve(onnxDir, "model_quantized.onnx"));
}

export function getLocalModelInfo(): LocalModelInfo | null {
  if (!hasLocalModel()) return null;
  const dir = localModelDir();
  const onnxDir = resolve(dir, "onnx");
  const model = getCurrentModel();
  const quantFile = resolve(onnxDir, "model_quantized.onnx");
  const selectedFile = resolve(onnxDir, downloadableModelFileName(model));
  const fullFile = resolve(onnxDir, "model.onnx");
  let variant: "fp32" | "q4" | "q8";
  if (model.dtype === "q4" || model.dtype === "q4f16" || model.dtype === "bnb4") variant = "q4";
  else if (model.dtype) variant = model.dtype === "fp32" || model.dtype === "fp16" ? "fp32" : "q8";
  else variant = existsSync(quantFile) ? "q8" : "fp32";
  const onnxFile = model.dtype ? selectedFile : variant === "q8" ? quantFile : fullFile;
  let onnxSize = 0, otherSize = 0;
  try { onnxSize = statSync(onnxFile).size; } catch {}
  for (const f of ["config.json", "tokenizer.json", "tokenizer_config.json"]) {
    try { otherSize += statSync(resolve(dir, f)).size; } catch {}
  }
  return { path: dir, variant, onnxSize, otherSize };
}

function fmtSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(0)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`;
  return `${bytes} B`;
}

function resolveModelPath(): string {
  if (hasLocalModel()) return localModelDir();
  return getCurrentModel().hfRepo;
}

export async function initialize(): Promise<boolean> {
  const wanted = getCurrentModel().id;
  if (currentModelId !== wanted) {
    pipeline = null; initPromise = null; initError = null; currentModelId = wanted;
  }
  if (pipeline) return true;
  if (initPromise) return initPromise;
  initPromise = doInit();
  return initPromise;
}

export function isAvailable(): boolean { return pipeline !== null && currentModelId === getCurrentModel().id; }

export function downloadModel(modelId?: string): { ok: boolean; msg: string } {
  const m = modelId ? findModel(modelId) : getCurrentModel();
  if (!m) return { ok: false, msg: `Unknown model: ${modelId}` };
  if (m.localPath) return { ok: true, msg: `Local model is already registered: ${m.localPath}` };
  const dirName = m.hfRepo.split("/").pop()!;
  const targetDir = join(modelsDir(), dirName);
  const onnxDir = join(targetDir, "onnx");
  const onnxFile = downloadableModelFileName(m);

  if (existsSync(resolve(targetDir, "config.json")) && existsSync(resolve(onnxDir, onnxFile))) {
    return { ok: true, msg: `Model already exists: ${dirName}` };
  }

  try {
    mkdirSync(onnxDir, { recursive: true });
    const baseUrl = `https://hf-mirror.com/${m.hfRepo}/resolve/main`;
    const files: [string, string][] = [
      ["config.json", resolve(targetDir, "config.json")],
      ["tokenizer_config.json", resolve(targetDir, "tokenizer_config.json")],
      ["tokenizer.json", resolve(targetDir, "tokenizer.json")],
      [`onnx/${onnxFile}`, resolve(onnxDir, onnxFile)],
    ];
    for (const [rel, out] of files) {
      execSync(`curl -L -f -s -o "${out}" "${baseUrl}/${rel}"`, { timeout: 600_000 });
    }
    return { ok: true, msg: `Downloaded: ${dirName} (${fmtSize(m.int8Size)})` };
  } catch (e: any) {
    return { ok: false, msg: `Download failed: ${e?.message || String(e)}` };
  }
}

export function getInitError(): string | null { return initError; }
export function getModelName(): string { return getCurrentModel().name; }
export function getModelRepo(): string { return getCurrentModel().localPath ?? getCurrentModel().hfRepo; }

export function getModelSource(): string {
  if (!pipeline) return "not loaded";
  const info = getLocalModelInfo();
  if (info) return `local (${info.variant.toUpperCase()}, ${fmtSize(info.onnxSize)})`;
  return "remote (HuggingFace Hub)";
}

export function getLoadedVariant(): string { return loadedVariant; }

export async function embed(text: string, kind: "document" | "query" = "document"): Promise<number[]> {
  const model = getCurrentModel();
  const input = kind === "query" && model.queryInstruction
    ? `Instruct: ${model.queryInstruction}\nQuery:${text}`
    : text;
  const pipe = await ensurePipeline();
  const result = await pipe(input, embeddingOptions(model));
  return Array.from(result.data) as number[];
}

export async function embedQuery(text: string): Promise<number[]> {
  return embed(text, "query");
}

export async function embedBatch(texts: string[]): Promise<number[][]> {
  const pipe = await ensurePipeline();
  const results: number[][] = [];
  for (const text of texts) {
    const result = await pipe(text, embeddingOptions());
    results.push(Array.from(result.data) as number[]);
  }
  return results;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]; normA += a[i] * a[i]; normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

async function doInit(): Promise<boolean> {
  try {
    const { pipeline: transformersPipeline, env } = await loadSemanticRuntime();
    const isLocal = hasLocalModel();
    if (isLocal) { env.allowLocalModels = true; }

    const modelPath = resolveModelPath();
    const pipelineOpts: any = {};
    const model = getCurrentModel();
    if (model.dtype) pipelineOpts.dtype = model.dtype;
    if (isLocal) {
      const onnxDir = resolve(localModelDir(), "onnx");
      if (!model.dtype && !existsSync(resolve(onnxDir, "model.onnx"))
          && existsSync(resolve(onnxDir, "model_quantized.onnx"))) {
        // Transformers.js 将 q8 映射为 model_quantized.onnx。显式设置可避免 CPU
        // 默认 fp32 的警告，也不会把本地 INT8 权重误当作 FP32 文件。
        pipelineOpts.dtype = "q8";
      }
      pipelineOpts.progress_callback = null;
    }

    pipeline = await transformersPipeline("feature-extraction", modelPath, pipelineOpts);
    const info = getLocalModelInfo();
    loadedVariant = info?.variant ?? "remote";
    initError = null;
    return true;
  } catch (e: any) {
    initError = e?.message || String(e);
    pipeline = null;
    return false;
  } finally {
    initPromise = null;
  }
}

function embeddingOptions(model: ModelInfo = getCurrentModel()): { pooling: "mean" | "last_token"; normalize: true } {
  return { pooling: model.pooling ?? "mean", normalize: true };
}

async function ensurePipeline(): Promise<any> {
  if (isAvailable()) return pipeline;
  const ok = await initialize();
  if (!ok) throw new Error(`Embedder not initialized: ${initError || "unknown"}`);
  return pipeline;
}
