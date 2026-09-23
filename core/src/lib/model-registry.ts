// model-registry.ts — 模型中间层 (v1.0)

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { embeddingModelsFile } from "../config.js";
import { readModelId, writeModelId } from "./store-config.js";

export type EmbeddingDtype = "fp32" | "fp16" | "q4" | "q4f16" | "q8" | "int8" | "uint8" | "bnb4";
export type EmbeddingPooling = "mean" | "last_token";

export interface ModelInfo {
  id: string;
  name: string;
  hfRepo: string;
  localPath?: string;
  dim: number;
  description: string;
  languages: string[];
  maxTokens: number;
  int8Size: number;
  fp32Size: number;
  /** Transformers.js ONNX variant. Omitted for legacy built-ins. */
  dtype?: EmbeddingDtype;
  /** Pooling strategy required by the model family. */
  pooling?: EmbeddingPooling;
  /** Retrieval instruction applied to queries only. */
  queryInstruction?: string;
}

export interface RegisterLocalModelInput {
  id: string;
  name?: string;
  path: string;
  dim: number;
  maxTokens: number;
  pooling: EmbeddingPooling;
  dtype: EmbeddingDtype;
  queryInstruction?: string;
}

interface RegisteredModelsFile {
  models: ModelInfo[];
}

export const BUILTIN_MODELS: ModelInfo[] = [
  {
    id: "bge-base-zh-v1.5",
    name: "BGE Base Chinese v1.5",
    hfRepo: "Xenova/bge-base-zh-v1.5",
    dim: 768,
    description: "BAAI Chinese-optimized, MTEB Chinese leaderboard top, suitable for Chinese technical docs",
    languages: ["zh", "en"],
    maxTokens: 512,
    int8Size: 130_000_000,
    fp32Size: 390_000_000,
  },
  {
    id: "bge-m3",
    name: "BGE M3",
    hfRepo: "Xenova/bge-m3",
    dim: 1024,
    description: "BAAI multilingual multi-granularity, 100+ languages, 8192 token support, best for mixed CN/EN notes",
    languages: ["zh", "en", "fr", "de", "ja", "ko", "es", "ru", "ar"],
    maxTokens: 8192,
    int8Size: 340_000_000,
    fp32Size: 2_200_000_000,
  },
  {
    id: "paraphrase-multilingual",
    name: "Paraphrase Multilingual MiniLM",
    hfRepo: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
    dim: 384,
    description: "Lightweight multilingual model, 50+ languages, suitable for mixed-language knowledge bases",
    languages: ["zh", "en", "fr", "de", "ja", "ko"],
    maxTokens: 128,
    int8Size: 118_000_000,
    fp32Size: 470_000_000,
  },
  {
    id: "qwen3-embedding-0.6b-q8",
    name: "Qwen3 Embedding 0.6B Q8",
    hfRepo: "onnx-community/Qwen3-Embedding-0.6B-ONNX",
    dim: 1024,
    description: "Qwen3 multilingual embedding preset with Q8 weights; recommended balance for local Pwiki retrieval",
    languages: ["multilingual"],
    maxTokens: 8192,
    int8Size: 614_000_000,
    fp32Size: 2_401_000_000,
    dtype: "q8",
    pooling: "last_token",
    queryInstruction: "Given a search query, retrieve relevant technical knowledge",
  },
  {
    id: "qwen3-embedding-0.6b-q4",
    name: "Qwen3 Embedding 0.6B Q4",
    hfRepo: "onnx-community/Qwen3-Embedding-0.6B-ONNX",
    dim: 1024,
    description: "Qwen3 multilingual embedding preset with Q4 weight-only quantization",
    languages: ["multilingual"],
    maxTokens: 8192,
    int8Size: 914_000_000,
    fp32Size: 2_401_000_000,
    dtype: "q4",
    pooling: "last_token",
    queryInstruction: "Given a search query, retrieve relevant technical knowledge",
  },
];

export function getBuiltinModels(): ModelInfo[] { return BUILTIN_MODELS; }

export function getRegisteredModels(): ModelInfo[] {
  try {
    const file = embeddingModelsFile();
    if (!existsSync(file)) return [];
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as RegisteredModelsFile;
    return Array.isArray(parsed.models) ? parsed.models : [];
  } catch {
    return [];
  }
}

export function getModels(): ModelInfo[] {
  return [...BUILTIN_MODELS, ...getRegisteredModels()];
}

export function findModel(id: string): ModelInfo | undefined { return getModels().find(m => m.id === id); }

export function registerLocalModel(input: RegisterLocalModelInput): ModelInfo {
  const id = input.id.trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    throw new Error("Model id may contain only letters, numbers, dot, underscore, and hyphen");
  }
  if (BUILTIN_MODELS.some((model) => model.id === id)) {
    throw new Error(`Cannot replace built-in model: ${id}`);
  }
  if (!Number.isInteger(input.dim) || input.dim < 1) throw new Error("dim must be a positive integer");
  if (!Number.isInteger(input.maxTokens) || input.maxTokens < 1) throw new Error("maxTokens must be a positive integer");
  if (input.pooling !== "mean" && input.pooling !== "last_token") {
    throw new Error("pooling must be mean or last_token");
  }
  if (!["fp32", "fp16", "q4", "q4f16", "q8", "int8", "uint8", "bnb4"].includes(input.dtype)) {
    throw new Error("unsupported embedding dtype");
  }

  const localPath = resolve(input.path);
  if (!existsSync(localPath) || !statSync(localPath).isDirectory()) {
    throw new Error(`Model directory not found: ${localPath}`);
  }
  const modelFile = join(localPath, "onnx", onnxFileForDtype(input.dtype));
  if (!existsSync(modelFile)) throw new Error(`ONNX file not found: ${modelFile}`);
  for (const file of ["config.json", "tokenizer.json", "tokenizer_config.json"]) {
    if (!existsSync(join(localPath, file))) throw new Error(`Model file not found: ${join(localPath, file)}`);
  }

  const model: ModelInfo = {
    id,
    name: input.name?.trim() || id,
    hfRepo: `local:${id}`,
    localPath,
    dim: input.dim,
    description: `User-registered local ONNX embedding model (${input.dtype}, ${input.pooling})`,
    languages: ["custom"],
    maxTokens: input.maxTokens,
    int8Size: statSync(modelFile).size,
    fp32Size: 0,
    dtype: input.dtype,
    pooling: input.pooling,
    queryInstruction: input.queryInstruction?.trim() || undefined,
  };
  const models = getRegisteredModels().filter((candidate) => candidate.id !== id);
  models.push(model);
  writeFileSync(embeddingModelsFile(), JSON.stringify({ models }, null, 2), "utf-8");
  return model;
}

function onnxFileForDtype(dtype: EmbeddingDtype): string {
  const names: Record<EmbeddingDtype, string> = {
    fp32: "model.onnx",
    fp16: "model_fp16.onnx",
    q4: "model_q4.onnx",
    q4f16: "model_q4f16.onnx",
    q8: "model_quantized.onnx",
    int8: "model_int8.onnx",
    uint8: "model_uint8.onnx",
    bnb4: "model_bnb4.onnx",
  };
  return names[dtype];
}

export function getCurrentModel(): ModelInfo {
  const id = readModelId();
  return findModel(id) ?? BUILTIN_MODELS[0];
}

export function selectModel(id: string): ModelInfo | null {
  const m = findModel(id);
  if (!m) return null;
  writeModelId(m.id);
  return m;
}

export function getDefaultModelId(): string { return BUILTIN_MODELS[0].id; }
