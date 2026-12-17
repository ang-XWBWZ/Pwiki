// A single paired-experiment cell. The agent loop has no access to fixture oracles.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { outputFormat } from "./structured.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = fileURLToPath(new URL("../../mcp/dist/index.js", import.meta.url));
const skillRoot = new URL("../../skills/pwiki/", import.meta.url);
const files = ["SKILL.md", "references/deployments.md", "references/handoff.md"];
// Static sandbox policy, independent of task, model and documentation condition.
const permitted = new Set(["wiki_status", "wiki_context", "wiki_list_files", "wiki_search",
  "wiki_read_entry", "wiki_minutes", "wiki_checkpoint"]);
const maxTurns = 8;
const transportPrompt = [
  "完成用户的任务。每轮只输出一个 JSON 对象，不要加其他文字。",
  '调用一个工具：{"name":"工具名","arguments":{}}，arguments 是该工具的参数对象。',
  '结束并回答用户：{"final":"回答内容"}。',
].join("\n");
const hash = s => createHash("sha256").update(s).digest("hex");
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);

export function action(raw) {
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!object(obj)) return null;
  const n = Object.keys(obj).length;
  if (n === 1 && typeof obj.final === "string" && obj.final.trim()) return obj;
  if (n === 2 && typeof obj.name === "string" && obj.name && object(obj.arguments)) return obj;
  return null;
}

export function discovery(tools, bare) {
  const selected = tools.filter(t => permitted.has(t.name))
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  if (new Set(selected.map(t => t.name)).size !== permitted.size) throw Error("Incomplete MCP discovery");
  return JSON.stringify(selected, (key, value) =>
    bare && key === "description" && typeof value === "string" ? undefined : value);
}

function instructions(menu, withSkill, entryOnly = false) {
  const docs = withSkill ? (entryOnly ? files.slice(0, 1) : files).map(name => name + "\n" + readFileSync(new URL(name, skillRoot), "utf8")).join("\n") : "";
  const system = [transportPrompt, "可用工具：\n" + menu, docs].filter(Boolean).join("\n\n");
  return { system, systemHash: hash(system), schemaHash: hash(menu), skillHash: docs ? hash(docs) : null };
}

export async function session(root, run) {
  const project = join(root, "project");
  const client = new Client({ name: "trial", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [server], cwd: root,
    env: { HOME: root, WIKI_HOME: join(root, "wiki"), WIKI_SOURCE: project, WIKI_MODELS_DIR: join(root, "models") },
  });
  const call = async (name, args = {}) => {
    const reply = await client.callTool({ name, arguments: args });
    if (reply.isError || !reply.structuredContent) throw Error("Fixture " + name + ": " + JSON.stringify(reply.content));
    return reply.structuredContent;
  };
  try {
    await client.connect(transport);
    return await run({ client, call, project });
  } finally {
    await client.close();
  }
}

// Never honor proxies via redirects, OLLAMA_HOST, a remote alias or an implicit pull.
async function api(endpoint, body) {
  const response = await fetch("http://127.0.0.1:11434/api/" + endpoint, {
    redirect: "error", signal: AbortSignal.timeout(180_000),
    ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (endpoint === "chat" && response.status === 400 && /exceeds the available context size/.test(data.error)) {
    return { contextError: data.error };
  }
  if (endpoint === "chat" && data.error === "prediction aborted, token repeat limit reached") {
    return { repeatError: data.error };
  }
  if (!response.ok || data.error) throw Error("Ollama " + endpoint + ": " + (data.error || response.status));
  return data;
}

export async function localModel(model, request = api) {
  if (!/^[\w.-]+:[\w.-]+$/.test(model) || /cloud/i.test(model)) throw Error("Expected a local model:tag");
  const tag = (await request("tags")).models.find(t => t.name === model);
  if (!tag || tag.remote_host || tag.remote_model || !(tag.size > 0) || !tag.digest) throw Error("Local model unavailable: " + model);
  const info = await request("show", { model });
  if (info.remote_model || info.remote_host || info.details?.format !== "gguf") throw Error("Expected local GGUF weights");
  return { modelDigest: tag.digest, modelDetails: tag.details, ollamaVersion: (await request("version")).version };
}

export async function dialogue({ system, prompt, infer, client }) {
  const messages = [{ role: "system", content: system }, { role: "user", content: prompt }];
  const turns = [], trace = [];
  const end = (stop, final = "") => ({ stop, final, turns, trace });
  for (let step = 0; step < maxTurns; step++) {
    const completion = await infer(messages);
    if (completion.contextError) {
      turns.push({ contextError: completion.contextError });
      return end("context_limit");
    }
    if (completion.repeatError) {
      turns.push({ repeatError: completion.repeatError });
      return end("repeat_limit");
    }
    const { message, done, done_reason, prompt_eval_count, eval_count, total_duration } = completion;
    if (!done || !done_reason || typeof message?.content !== "string") throw Error("Incomplete Ollama response");
    const raw = message.content;
    turns.push({ raw, done_reason, prompt_eval_count, eval_count, total_duration });
    if (done_reason === "length") return end("generation_limit");
    if (done_reason !== "stop") throw Error("Unexpected completion reason: " + done_reason);
    const next = action(raw);
    if (!next) return end("invalid_action");
    if ("final" in next) return end("final", next.final);
    const { name, arguments: args } = next;
    if (!permitted.has(name)) return end("unknown_tool");
    const repeated = trace.some(t => t.name === name && isDeepStrictEqual(t.args, args));
    const reply = await client.callTool(next);
    const isError = Boolean(reply.isError);
    const result = reply.structuredContent ?? reply.content;
    const errorType = !isError ? null : reply.content.some(c => c.text?.includes("MCP error -32602"))
      ? "invalid_params" : "tool_error";
    trace.push({ name, args, result, isError, errorType, repeated });
    messages.push({ role: "assistant", content: raw }, { role: "user", content: JSON.stringify({ isError, result }) });
  }
  return end("turn_limit");
}

async function main([file, model, caseId, condition, seedArg = "21115", ...extra]) {
  const { TASKS, prepare } = await import("./fixtures.mjs");
  const seed = Number(seedArg);
  if (!file || !TASKS.includes(caseId) || !["off", "skill", "bare", "skill-bare", "short", "short-envelope", "short-typed"].includes(condition)
    || extra.length || !Number.isSafeInteger(seed) || seed < 0) {
    throw Error("Usage: node run.mjs OUT_JSON MODEL CASE_ID off|skill|bare|skill-bare|short|short-envelope|short-typed [SEED]");
  }
  const meta = await localModel(model);
  const options = { seed, num_ctx: 12288, num_predict: 384, temperature: 0 };
  // Atomic mkdir: never reuse or clean up a preexisting directory.
  const parent = process.env.PWIKI_TRIAL_PARENT;
  const root = parent ? resolve(parent, "cell") : mkdtempSync(join(tmpdir(), "pwiki-trial-"));
  if (parent) mkdirSync(root, { mode: 0o700 });
  try {
    mkdirSync(join(root, "project"));
    const { prompt, score } = await session(root, ({ project, call }) => prepare(caseId, { project, call, seed }));
    const trial = await session(root, async ({ client }) => {
      const { tools, nextCursor } = await client.listTools();
      if (nextCursor) throw Error("Unexpected paginated tool list");
      const menu = discovery(tools, condition.endsWith("bare"));
      const entryOnly = condition.startsWith("short");
      const spec = instructions(menu, condition.startsWith("skill") || entryOnly, entryOnly);
      const config = { model, options, stream: false, format: outputFormat(condition, menu), truncate: false };
      const infer = messages => api("chat", { ...config, messages });
      return { config, ...spec, ...await dialogue({ system: spec.system, prompt, infer, client }) };
    });
    const result = await session(root, ({ call }) => score({ call, trace: trial.trace, final: trial.final }));
    const row = { model, caseId, condition, seed, ...meta, maxTurns, prompt, ...trial, score: result };
    writeFileSync(file, JSON.stringify(row, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
