import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

export interface Launch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

type JsonObject = Record<string, unknown>;
function record(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readConfig(path: string): Buffer | undefined {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return undefined;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      throw new Error("Client config must be a regular, non-linked JSON file.");
    }
    if (info.size > 4 * 1024 * 1024) throw new Error("Client config exceeds 4 MiB. Merge the printed entry manually.");
    return readFileSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error) throw new Error("Cannot read the client config. Check its file permissions.");
    throw error;
  }
}

function writeExclusive(path: string, bytes: Buffer | string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    try { unlinkSync(path); } catch {}
    throw error;
  }
  closeSync(fd);
}

// The caller selects the file explicitly. No desktop detection, credential copying or overwrite of an existing entry.
export function installClientConfig(file: string, launch: Launch): { file: string; changed: boolean; backup?: string } {
  const path = resolve(file);
  const before = readConfig(path);
  let config: unknown = {};
  if (before) {
    try { config = JSON.parse(before.toString("utf8").replace(/^\uFEFF/, "")); }
    catch { throw new Error("Client config is not strict JSON. Merge the printed entry manually."); }
  }
  if (!record(config)) throw new Error("Client config must contain a JSON object.");
  const servers = config.mcpServers === undefined ? {} : config.mcpServers;
  if (!record(servers)) throw new Error("Client config mcpServers must contain a JSON object.");
  if (Object.hasOwn(servers, "pwiki")) {
    if (isDeepStrictEqual(servers.pwiki, launch)) return { file: path, changed: false };
    throw new Error("Client already has a different pwiki entry. Review it and make the change manually.");
  }
  const updated = JSON.stringify({ ...config, mcpServers: { ...servers, pwiki: launch } }, null, 2) + "\n";
  const suffix = ".pwiki-" + randomUUID();
  const staged = path + suffix + ".tmp";
  const backup = before ? path + suffix + ".bak" : undefined;
  try {
    writeExclusive(staged, updated);
    if (backup && before) {
      writeExclusive(backup, before);
      if (!readConfig(path)?.equals(before)) throw new Error("Client config changed. Close the client and retry.");
      renameSync(staged, path);
    } else {
      // Unlike rename, this refuses to replace a config created after our initial inspection.
      linkSync(staged, path);
    }
  } finally {
    try { unlinkSync(staged); } catch {}
  }
  return { file: path, changed: true, ...(backup ? { backup } : {}) };
}

export async function verifyLocalConnection(launch: Launch, query?: string) {
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"), import("@modelcontextprotocol/sdk/client/stdio.js"),
  ]);
  const transport = new StdioClientTransport({ ...launch, stderr: "pipe" });
  transport.stderr?.on("data", () => { /* Do not echo child diagnostics or its environment. */ });
  const client = new Client({ name: "pwiki-onboarding-check", version: "1" });
  const options = { timeout: 15_000 };
  const abort = AbortSignal.timeout(30_000);
  const abortCheck = () => { void client.close().catch(() => undefined); };
  abort.addEventListener("abort", abortCheck, { once: true });
  try {
    await client.connect(transport, { ...options, signal: abort });
    const info = await client.callTool({ name: "wiki_status", arguments: {} }, undefined, options);
    if (info.isError || !record(info.structuredContent)) throw new Error("MCP status failed. Check Pwiki's data directory and server version.");
    if (["unavailable", "setup_error"].includes(String(info.structuredContent.state))) {
      throw new Error("MCP started but the source or data directory is unavailable. Check the path and permissions.");
    }
    const files = typeof info.structuredContent.files === "number" ? info.structuredContent.files : 0;
    if (query === undefined) return { files };
    const result = await client.callTool({ name: "wiki_context", arguments: { query, mode: "keyword", limit: 3 } }, undefined, options);
    if (result.isError || !record(result.structuredContent)) throw new Error("MCP retrieval failed. Check the selected project and Markdown directory.");
    const rows = Array.isArray(result.structuredContent.passages) ? result.structuredContent.passages : [];
    const cited = rows.find((item: unknown) => record(item) && typeof item.text === "string" && Boolean(item.text.trim()) &&
      record(item.citation) && typeof item.citation.sourceId === "string" &&
      typeof item.citation.path === "string" && Number.isInteger(item.citation.startLine) &&
      Number.isInteger(item.citation.endLine) && typeof item.citation.contentHash === "string" &&
      /^[a-f0-9]{64}$/.test(item.citation.contentHash));
    if (!cited) throw new Error("MCP connected but found no current citation. Try a term in your Markdown and run the check again.");
    return { files, citation: cited.citation as { path: string; startLine: number; endLine: number; contentHash: string }, text: cited.text as string };
  } finally {
    abort.removeEventListener("abort", abortCheck);
    await client.close().catch(() => undefined);
  }
}
