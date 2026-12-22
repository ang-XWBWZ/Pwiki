// A disposable end-to-end session using the same CLI configuration as a desktop client.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = mkdtempSync(join(tmpdir(), "pwiki-demo-"));
const source = join(root, "Pwiki");
const cli = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
const question = process.argv.slice(2).join(" ");
const query = question || "wiki_modify_entry 回读仓库原文 contentHash";

async function session(config, run) {
  const client = new Client({ name: "pwiki-demo", version: "1" });
  const transport = new StdioClientTransport(config);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent;
  };
  try {
    await client.connect(transport);
    const status = await call("wiki_status");
    assert.equal(status.state, "keyword");
    console.log(`  Connected to Pwiki · ${status.files} files · local keyword search\n`);
    await run(call);
  } finally {
    await client.close();
  }
}

try {
  for (const dir of ["", "api/", "cli/", "core/", "mcp/", "webpage/"]) {
    const file = dir + "README.md";
    mkdirSync(dirname(join(source, file)), { recursive: true });
    copyFileSync(new URL("../../" + file, import.meta.url), join(source, file));
  }
  const config = JSON.parse(execFileSync(process.execPath, [cli, "connect", source], {
    env: { WIKI_HOME: join(root, "wiki"), WIKI_MODELS_DIR: join(root, "models") },
  })).mcpServers.pwiki;

  console.log("\n01   A new agent opens the project");
  await session(config, async call => {
    const context = await call("wiki_context", { query, limit: question ? 3 : 1 });
    console.log("  " + query);
    if (!context.passages.length) console.log("  " + context.next);
    for (const { citation: c, text } of context.passages) {
      console.log(`\n  ${c.path}#L${c.startLine}-L${c.endLine}\n  ${text.trim().replaceAll("\n", "\n  ")}`);
    }
    if (question) return;
    const first = context.passages[0];
    assert.equal(first.citation.path, "mcp/README.md");
    assert(first.text.includes("回读仓库原文并校验 `contentHash`"));
    // A separate local operator writes; the Agent's normal session stays read-only.
    const c = first.citation;
    execFileSync(process.execPath, [cli, "remember", "area-writes", "After replacing a note, read it back and verify contentHash.",
      "--source", c.sourceId, "--path", c.path, "--lines", `${c.startLine}-${c.endLine}`, "--hash", c.contentHash],
      { env: config.env });
    console.log("\n  Saved this decision with its source. Closing the agent.");
  });

  if (!question) {
    console.log("\n02   A different process resumes the project");
    await session(config, async call => {
      const [note] = (await call("wiki_context")).decisions;
      assert.equal(note.state, "unchanged");
      console.log("  Source unchanged · " + note.decision);
      console.log("\n03   Someone edits the cited document outside Pwiki");
      const file = join(source, note.citation.path);
      writeFileSync(file, readFileSync(file, "utf8").replace("回读仓库原文并校验 `contentHash`", "回读（模拟修改，校验方式待定）"));
      const { changes } = await call("wiki_status", { checkChanges: true });
      assert.equal(changes.modified, 1);
      console.log(`  Read-only check · ${changes.changes[0].path} modified · ${changes.unchanged} unchanged`);
      const [before] = (await call("wiki_context")).decisions;
      assert.equal(before.state, "review");
      assert(!before.decision);
      console.log("  Review required · Previous guidance withheld before refresh.");
      const update = await call("wiki_refresh", { source: note.citation.sourceId });
      assert.equal(update.changes.index, "updated");
      const [after] = (await call("wiki_context")).decisions;
      assert.equal(after.state, "review");
      assert(!after.decision);
      console.log("  One document reindexed · The decision still needs a human review.\n");
    });
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
