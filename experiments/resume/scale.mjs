// A repeatable, local end-to-end workload. Timings are observations, not pass criteria.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const size = Number(process.argv[2] ?? 1000);
if (!Number.isSafeInteger(size) || size < 10 || size > 10000) throw new Error("Choose 10 to 10000 files");
const root = mkdtempSync(join(tmpdir(), "pwiki-scale-"));
const source = join(root, "docs");
const path = i => join(source, "section-" + i % 10, i + ".md");
const env = { WIKI_SOURCE: source, WIKI_HOME: join(root, "wiki"), WIKI_MODELS_DIR: join(root, "models") };
const server = fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url));
const metrics = { files: size };
async function session(label, run) {
  const client = new Client({ name: "pwiki-scale", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server], env });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert(!result.isError, result.content[0].text);
    return result.structuredContent;
  };
  try {
    const start = performance.now();
    await client.connect(transport);
    await client.listTools();
    const status = await call("wiki_status");
    assert.equal(status.files, size);
    const result = await call("wiki_context", { query: "SapphireRecord" });
    assert(result.passages[0]?.text.includes("SapphireRecord"));
    metrics[label] = Math.round(performance.now() - start);
    await run(call, status);
  } finally {
    await client.close();
  }
}

try {
  for (let i = 0; i < 10; i++) mkdirSync(join(source, "section-" + i), { recursive: true });
  for (let i = 0; i < size; i++) {
    const topic = i === 1 ? "SapphireRecord" : "Module" + i;
    writeFileSync(path(i), `# 运行记录 ${i}\n\n## Project notes\n\nModule ${i} belongs to team ${i % 10}.\n\n## 变更\n\n${topic} 使用本地索引保存文档。\n每次修改都要校验来源和上下文。\n`);
  }
  await session("firstCitedMs", async (call, status) => {
    const stamp = statSync(path(2)).mtime;
    writeFileSync(path(2), "# 变更\n\nCopperRecord 已经更新。\n");
    utimesSync(path(2), stamp, stamp);
    unlinkSync(path(3));
    writeFileSync(path(size), "# New\n\nOrchidRecord");
    for (const label of ["refreshThreeMs", "refreshUnchangedMs"]) {
      const start = performance.now();
      await call("wiki_refresh", { source: status.sourceId });
      metrics[label] = Math.round(performance.now() - start);
    }
    for (const query of ["CopperRecord", "OrchidRecord"]) {
      const result = await call("wiki_context", { query });
      assert(result.passages.some(p => p.text.includes(query)));
    }
    assert.equal((await call("wiki_context", { query: "Module3", pathPrefix: "section-3/3.md" })).files, 0);
  });
  await session("reconnectCitedMs", async () => {});
  console.log(metrics);
} finally {
  rmSync(root, { recursive: true, force: true });
}
