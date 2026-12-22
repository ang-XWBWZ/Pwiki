// Loopback-only M2 fixture. Not a daemon or a production identity boundary.
// Trusted fixture directories only; no TLS, OAuth, browser origins or external bind.
import { createServer } from "node:http";
import { mkdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const require = createRequire(new URL("../../mcp/package.json", import.meta.url));
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { z } = require("zod");

import { sourceRefForPath } from "@llangtop/pwiki-core";

const ok = value => ({ structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = code => ({ ...ok({ code }), isError: true });
const remoteCodes = new Set([
  "CHECKPOINT_CONFLICT", "INVALID_CHECKPOINT", "INVALID_PATH", "NOT_AUTHORIZED",
  "NOT_FOUND", "STALE_REFERENCE", "TASK_NOT_FOUND", "WRITE_BUSY",
]);

export async function openProject({ dataDir, sourcePath, backend }) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const [home, source] = await Promise.all([realpath(dataDir), realpath(sourcePath)]);
  const client = new Client({ name: "pwiki-loopback-gateway", version: "0.1.0" });
  const request = (name, args) => client.callTool({ name, arguments: args });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve(backend)],
      cwd: home,
      stderr: "ignore",
      env: {
        HOME: home, WIKI_HOME: home, WIKI_SOURCE: source,
        WIKI_MODELS_DIR: join(home, "models"), CUDA_VISIBLE_DEVICES: "", PWIKI_TRUSTED_CHECKPOINT_WRITE: "1",
      },
    }));
    const status = (await request("wiki_status", {})).structuredContent;
    const binding = status?.sources?.find(entry => entry.id === sourceRefForPath(source).id);
    if (!binding?.id || status?.sourceId !== binding.id || status.state === "setup_error") {
      throw new Error("Project fixture could not resolve its configured source.");
    }
    return {
      sourceId: binding.id,
      async run(name, args) {
        const response = await request(name, { ...args, source: binding.id });
        if (response.isError) {
          const code = response.structuredContent?.code;
          return fail(remoteCodes.has(code) ? code : "PROJECT_OPERATION_FAILED");
        }
        return response.structuredContent ? ok(response.structuredContent) : fail("PROJECT_OPERATION_FAILED");
      },
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

const id = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u);
const relative = z.string().min(1).max(512).refine(path =>
  !/[\\:\x00-\x1f]/u.test(path) && path.split("/").every(part => part && part !== "." && part !== ".."));
const markdown = relative.refine(path => /\.md$/iu.test(path));
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const text = max => z.string().trim().min(1).max(max);
const offset = z.number().int().nonnegative().max(1_000_000).optional();
const count = max => z.number().int().min(1).max(max).optional();
const budget = z.number().int().min(100).max(24000).optional();
const statuses = ["active", "blocked", "paused", "pending", "completed", "cancelled", "retracted"];

function toolsFor(project, identity) {
  const server = new McpServer({ name: "pwiki-m1-loopback", version: "0.1.0" });
  const register = (name, description, shape, run, readOnlyHint = true) =>
    server.registerTool(name, { description, inputSchema: z.object(shape).strict(), annotations: { readOnlyHint } },
      args => Promise.resolve().then(() => run(args)).catch(() => fail("PROJECT_OPERATION_FAILED")));
  register("wiki_status", "Check this assigned project; then call wiki_context.", {}, () =>
    ok({ projectId: identity.projectId, sourceId: project.sourceId, canWrite: identity.canWrite === true }));
  register("wiki_context", "After wiki_status, search keywords or find tasks. Use taskId to resume one task.",
    { query: text(200).optional(), taskId: id.optional(), taskOffset: offset, includeClosed: z.boolean().optional(),
      pathPrefix: relative.optional(), limit: count(10), budget },
    args => project.run("wiki_context", { ...args, mode: "keyword" }));
  register("wiki_list_files", "List this project's indexed files; pass a path to wiki_read_entry.",
    { pathPrefix: relative.optional(), offset, limit: count(100) }, args => project.run("wiki_list_files", args));
  register("wiki_read_entry", "Read a listed Markdown path and return its revision and checkpoint reference.",
    { path: markdown }, args => project.run("wiki_read_entry", args));
  register("wiki_minutes", "After choosing a task, read its history; use wiki_context for current progress.",
    { taskId: id, offset, limit: count(10), budget }, args => project.run("wiki_minutes", args));

  if (identity.canWrite === true) {
    register("wiki_checkpoint", "Only with explicit user authorization, append progress; verify via wiki_context.",
      { taskId: id, id, previousId: id.optional(), authorization: z.literal("user"),
        title: text(100), status: z.enum(statuses).optional(),
        verified: text(2000).optional(), unverified: text(2000).optional(),
        pendingDecision: text(2000).optional(), next: text(2000).optional(),
        references: z.array(z.object({
          sourceId: text(128), path: markdown, contentHash: revision.optional(),
        }).strict()).max(8).optional() },
      args => args.references?.some(ref => ref.sourceId !== project.sourceId)
        ? fail("INVALID_CHECKPOINT") : project.run("wiki_checkpoint", { ...args, author: identity.author }), false);
  }
  return server;
}

export async function startGateway({ resolveIdentity, projects }) {
  const web = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    if (req.url !== "/mcp") return res.writeHead(404).end();
    if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
    if (req.headers.host !== "127.0.0.1:" + web.address().port || req.headers.origin !== undefined) {
      return res.writeHead(403).end();
    }
    if (!req.headers.authorization) return res.writeHead(401).end();
    try {
      // Re-evaluate the identity for every request; no browser or cached session authorization.
      const grant = await resolveIdentity(req.headers.authorization);
      if (!grant) return res.writeHead(401).end();
      const author = text(80).safeParse(grant.author);
      const identity = { projectId: grant.projectId, canWrite: grant.canWrite === true && author.success, author: author.data };
      const project = projects.get(identity.projectId);
      if (!project) return res.writeHead(403).end();
      const server = toolsFor(project, identity);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => { void server.close().catch(() => {}); });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((ok, fail) => {
    web.once("error", fail);
    web.listen(0, "127.0.0.1", () => {
      web.off("error", fail);
      ok();
    });
  });
  return {
    url: new URL("http://127.0.0.1:" + web.address().port + "/mcp"),
    close: () => new Promise((ok, fail) => web.close(error => error ? fail(error) : ok())),
  };
}
