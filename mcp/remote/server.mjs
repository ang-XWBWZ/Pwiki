#!/usr/bin/env node
import { createServer } from "node:https";
import { readFile, realpath, mkdir, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createAuthorizer } from "./auth.mjs";
import { openProject, toolsFor } from "./project.mjs";

const MAX_BODY = 64 * 1024;
const MAX_IN_FLIGHT = 24;
const projectIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const loopback = new Set(["127.0.0.1", "::1"]);
const absolutePath = z.string().refine(isAbsolute);
const configSchema = z.object({
  resourceUrl: z.string().url(),
  bindHost: z.string().default("127.0.0.1"),
  bindPort: z.number().int().min(0).max(65535).default(8443),
  allowNonLoopback: z.boolean().default(false),
  refreshIntervalSeconds: z.number().int().min(0).max(3600).default(30),
  tls: z.object({ certFile: absolutePath, keyFile: absolutePath }).strict(),
  oauth: z.object({
    issuer: z.string().url(), introspectionUrl: z.string().url(),
    clientId: z.string().min(1), clientSecretFile: absolutePath,
  }).strict(),
  accessFile: absolutePath,
  projects: z.array(z.object({
    id: z.string().regex(projectIdPattern),
    dataDir: absolutePath, sourcePath: absolutePath, allowLegacyCheckpointWrite: z.boolean().optional(),
  }).strict()).min(1).max(32),
}).strict();

function within(root, other) {
  return root === other || other.startsWith(root.endsWith(sep) ? root : root + sep);
}

function json(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(data));
}

function body(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("error", reject);
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.pause();
        reject(Object.assign(new Error("Request too large"), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(Object.assign(new Error("Invalid JSON"), { status: 400 })); }
    });
  });
}

export async function startRemoteServer(input) {
  const config = configSchema.parse(input);
  const resource = new URL(config.resourceUrl);
  if (resource.protocol !== "https:" || resource.username || resource.password ||
      resource.search || resource.hash || resource.pathname !== "/mcp" || resource.href !== config.resourceUrl) {
    throw new Error("resourceUrl must be the canonical HTTPS URL ending in /mcp.");
  }
  if (!isIP(config.bindHost) || ["0.0.0.0", "::"].includes(config.bindHost) ||
      (!loopback.has(config.bindHost) && (!config.allowNonLoopback || config.bindPort === 0))) {
    throw new Error("Use loopback or explicitly approve binding to a specific non-wildcard IP and port.");
  }

  const definitions = [];
  const projectIds = new Set();
  // Resolve trusted administrator paths first. Refuse overlapping source and data
  // trees: a loaded project must not be able to index another project's storage.
  for (const def of config.projects) {
    if (projectIds.has(def.id)) throw new Error("Duplicate project ID.");
    projectIds.add(def.id);
    const sourcePath = await realpath(def.sourcePath);
    await mkdir(def.dataDir, { recursive: true, mode: 0o700 });
    const dataDir = await realpath(def.dataDir);
    if (!(await stat(sourcePath)).isDirectory() || !(await stat(dataDir)).isDirectory()) {
      throw new Error("Projects require directory paths.");
    }
    const paths = definitions.flatMap(def => [def.dataDir, def.sourcePath]);
    if (within(sourcePath, dataDir) || within(dataDir, sourcePath) ||
        [sourcePath, dataDir].some(path => paths.some(other => within(path, other) || within(other, path)))) {
      throw new Error("Project source and data directories must not overlap.");
    }
    definitions.push({ ...def, sourcePath, dataDir });
  }
  // Do not allow service credentials or its ACL to reside in indexed source trees.
  for (const path of [config.tls.keyFile, config.oauth.clientSecretFile, config.accessFile]) {
    const canonical = await realpath(path);
    if (definitions.some(def => within(def.sourcePath, canonical))) {
      throw new Error("Keep service credentials and ACL outside all indexed source directories.");
    }
    if (process.platform !== "win32" && ((await stat(canonical)).mode & 0o077) !== 0) {
      throw new Error("Service key, secret and ACL files must be readable only by their owner.");
    }
  }
  const authorize = await createAuthorizer({
    resourceUrl: resource.href, oauth: config.oauth, accessFile: config.accessFile,
  });
  const [key, cert] = await Promise.all([readFile(config.tls.keyFile), readFile(config.tls.certFile)]);
  const projects = new Map();
  const backend = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  let boundUrl, web, refreshTimer, refreshInFlight, inFlight = 0;
  const metadataPath = "/.well-known/oauth-protected-resource" + resource.pathname;
  const metadataUrl = new URL(metadataPath, resource).href;
  const discovery = {
    resource: resource.href,
    authorization_servers: [config.oauth.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["pwiki:read", "pwiki:write"],
  };

  try {
    for (const def of definitions) projects.set(def.id, await openProject({ ...def, backend }));
    web = createServer({
      key, cert, minVersion: "TLSv1.2", handshakeTimeout: 5_000, requestTimeout: 12_000,
      headersTimeout: 5_000, maxHeaderSize: 8192,
    }, async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (req.headers.host !== resource.host && !(config.bindPort === 0 && req.headers.host === boundUrl?.host)) {
        return json(res, 421, { error: "invalid_host" }, { Connection: "close" });
      }
      if (req.headers.origin !== undefined && req.headers.origin !== resource.origin) {
        return json(res, 403, { error: "invalid_origin" }, { Connection: "close" });
      }
      if ([metadataPath, "/.well-known/oauth-protected-resource"].includes(req.url)) {
        if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
        return json(res, 200, discovery);
      }
      if (req.url !== resource.pathname) return json(res, 404, { error: "not_found" });
      if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
      if (inFlight >= MAX_IN_FLIGHT) return json(res, 503, { error: "busy" }, { Connection: "close" });
      inFlight++;
      try {
        const selectedProject = req.headers["pwiki-project"];
        if (selectedProject !== undefined && (typeof selectedProject !== "string" || !projectIdPattern.test(selectedProject))) {
          return json(res, 400, { error: "invalid_project_selector" }, { Connection: "close" });
        }
        let identity;
        try { identity = await authorize(req.headers.authorization, selectedProject); }
        catch (error) {
          const status = [401, 403].includes(error?.status) ? error.status : 503;
          const code = status === 401 ? "invalid_token" : status === 403 ? "insufficient_scope" : "temporarily_unavailable";
          const challenge = status === 503 ? {} : { "WWW-Authenticate":
            'Bearer resource_metadata="' + metadataUrl + '", scope="pwiki:read"' +
            (error?.code === "missing_token" ? "" : ', error="' + code + '"') };
          return json(res, status, { error: code }, { Connection: "close", ...challenge });
        }
        const project = projects.get(identity.projectId);
        if (!project) return json(res, 403, { error: "insufficient_scope" }, { Connection: "close",
          "WWW-Authenticate": 'Bearer resource_metadata="' + metadataUrl + '", scope="pwiki:read", error="insufficient_scope"' });
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
          return json(res, 415, { error: "json_required" }, { Connection: "close" });
        }
        if (Number(req.headers["content-length"]) > MAX_BODY) {
          return json(res, 413, { error: "payload_too_large" }, { Connection: "close" });
        }
        let parsed;
        try { parsed = await body(req); }
        catch (error) {
          return json(res, error.status === 413 ? 413 : 400,
            { error: error.status === 413 ? "payload_too_large" : "invalid_json" }, { Connection: "close" });
        }
        const server = toolsFor(project, identity);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        try {
          await server.connect(transport);
          await transport.handleRequest(req, res, parsed);
        } finally { await server.close(); }
      } catch {
        if (!res.headersSent) json(res, 500, { error: "internal_error" }, { Connection: "close" });
        else if (!res.writableEnded) res.end();
      } finally { inFlight--; }
    });
    web.maxConnections = 64;
    web.setTimeout(15_000, socket => socket.destroy());
    await new Promise((ready, fail) => {
      web.once("error", fail);
      web.listen(config.bindPort, config.bindHost, () => { web.off("error", fail); ready(); });
    });
    boundUrl = new URL(resource.href);
    if (config.bindPort === 0) boundUrl.port = String(web.address().port);
    if (config.refreshIntervalSeconds > 0) {
      refreshTimer = setInterval(() => {
        if (refreshInFlight) return;
        refreshInFlight = Promise.allSettled([...projects.values()].map(project => project.refresh()))
          .finally(() => { refreshInFlight = undefined; });
      }, config.refreshIntervalSeconds * 1000);
      refreshTimer.unref();
    }
    return {
      url: boundUrl,
      async close() {
        clearInterval(refreshTimer);
        try {
          await new Promise((done, fail) => web.close(error => error ? fail(error) : done()));
        } finally {
          await refreshInFlight;
          await Promise.allSettled([...projects.values()].map(project => project.close()));
        }
      },
    };
  } catch (error) {
    if (web?.listening) web.close();
    await Promise.allSettled([...projects.values()].map(project => project.close()));
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: node mcp/remote/server.mjs /absolute/path/server.json");
    const config = JSON.parse(await readFile(process.argv[2], "utf8"));
    const server = await startRemoteServer(config);
    console.log("Pwiki MCP listening at " + server.url.href);
    const stop = () => void server.close().catch(() => { process.exitCode = 1; });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch {
    console.error("Pwiki remote startup failed. Check server configuration, TLS files, access file, and built MCP.");
    process.exitCode = 1;
  }
}
