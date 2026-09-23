import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initWikiConfig } from "../../config.js";
import { findModel, registerLocalModel } from "../model-registry.js";

describe("local embedding model registration", () => {
  it("persists pooling and exposes the registered model", () => {
    const root = mkdtempSync(join(tmpdir(), "pwiki-model-register-"));
    const wikiHome = join(root, "wiki");
    const modelDir = join(root, "qwen3-local");
    mkdirSync(join(modelDir, "onnx"), { recursive: true });
    for (const file of ["config.json", "tokenizer.json", "tokenizer_config.json"]) {
      writeFileSync(join(modelDir, file), "{}", "utf-8");
    }
    writeFileSync(join(modelDir, "onnx", "model_quantized.onnx"), "fixture", "utf-8");
    initWikiConfig({ basePath: wikiHome });

    registerLocalModel({
      id: "qwen3-local-q8",
      path: modelDir,
      dim: 1024,
      maxTokens: 8192,
      pooling: "last_token",
      dtype: "q8",
      queryInstruction: "Retrieve relevant knowledge",
    });

    expect(findModel("qwen3-local-q8")).toMatchObject({
      localPath: modelDir,
      pooling: "last_token",
      dtype: "q8",
    });
    const saved = JSON.parse(readFileSync(join(wikiHome, "embedding-models.json"), "utf-8"));
    expect(saved.models[0].pooling).toBe("last_token");
  });
});
