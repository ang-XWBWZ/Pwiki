// All services, credentials, source files and certificates in this test are synthetic.
// Run from a built checkout: npx tsc -b mcp && node --test mcp/remote/test/server.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const filename = fileURLToPath(import.meta.url);
const run = promisify(execFile);
const tlsDir = process.env.PWIKI_REMOTE_TEST_TLS_DIR;

if (!tlsDir) {
  test("M2 HTTPS gate: real SDK handoff, OAuth/ACL boundaries and backup restore", { timeout: 45000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "pwiki-remote-tls-"));
    try {
      // Install only the generated CA for the child process before any network calls.
      const caFile = join(dir, "ca.pem");
      const caKey = join(dir, "ca-key.pem");
      const certFile = join(dir, "server.pem");
      const keyFile = join(dir, "server-key.pem");
      const csrFile = join(dir, "server.csr");
      const extensions = join(dir, "extensions.ini");
      await writeFile(extensions, [
        "basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature,keyEncipherment",
        "extendedKeyUsage=serverAuth", "subjectAltName=IP:127.0.0.1", "",
      ].join("\n"));
      await run("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2", "-subj", "/CN=Pwiki Test Root",
        "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign",
        "-keyout", caKey, "-out", caFile,
      ]);
      await run("openssl", [
        "req", "-new", "-newkey", "rsa:2048", "-sha256", "-nodes", "-subj", "/CN=127.0.0.1",
        "-keyout", keyFile, "-out", csrFile,
      ]);
      await run("openssl", [
        "x509", "-req", "-sha256", "-days", "2", "-in", csrFile, "-CA", caFile,
        "-CAkey", caKey, "-CAcreateserial", "-extfile", extensions, "-out", certFile,
      ]);
      const env = { ...process.env, PWIKI_REMOTE_TEST_TLS_DIR: dir, NODE_EXTRA_CA_CERTS: caFile };
      delete env.NODE_TEST_CONTEXT;
      delete env.NODE_TLS_REJECT_UNAUTHORIZED;
      const child = spawn(process.execPath, ["--test", filename], { env, stdio: ["ignore", "pipe", "pipe"] });
      const logs = [];
      child.stdout.on("data", chunk => logs.push(chunk.toString()));
      child.stderr.on("data", chunk => logs.push(chunk.toString()));
      try {
        const [exit] = await once(child, "close", { signal: AbortSignal.timeout(35000) });
        assert.equal(exit, 0, logs.join(""));
      } finally {
        if (child.exitCode === null) child.kill();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
} else {
  const require = createRequire(new URL("../../package.json", import.meta.url));
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const { startRemoteServer } = await import("../server.mjs");

  const sourceFile = "docs/guide.md";
  const contentA = "# amberorchid\n\n关键词检索保留原文。\n";
  const contentB = "# violetfern\n\n这是另一个项目的同名文件。\n";
  const progress = {
    authorization: "user", taskId: "import", id: "start", title: "复测 Markdown 导入",
    verified: "关键词检索通过", unverified: "PDF 未复测", next: "复测 Markdown 导入",
  };
  const scopes = { read: "pwiki:read", write: "pwiki:read pwiki:write" };

  const send = (client, name, args = {}) => client.callTool({ name, arguments: args });
  async function invoke(client, name, args) {
    const result = await send(client, name, args);
    assert(!result.isError, name + ": " + JSON.stringify(result.content));
    assert(result.structuredContent, name + " missing structuredContent");
    return result.structuredContent;
  }

  async function expectDenied(request) {
    const result = await request.catch(error => {
      assert([-32601, -32602, 401, 403].includes(error.code), error.message);
      return { isError: true };
    });
    assert.equal(result.isError, true);
  }

  test("HTTPS: identity isolation, real M1 resume, live revocation and restore", { timeout: 30000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "pwiki-remote-fixture-"));
    const certFile = join(tlsDir, "server.pem");
    const keyFile = join(tlsDir, "server-key.pem");
    const secret = "fixture-introspection-secret";
    const clientSecretFile = join(root, "introspection-secret.txt");
    const accessFile = join(root, "access.json");
    const clients = new Set();
    const projects = ["a", "b"].map(id => ({
      id, dataDir: join(root, id, "data"), sourcePath: join(root, id, "documents"),
    }));
    const [projectA, projectB] = projects;
    const grants = [
      { subject: "alice", projectId: "a", role: "write", author: "Alice desktop" },
      { subject: "viewer", projectId: "a", role: "read", author: "Alice phone" },
      { subject: "bob", projectId: "b", role: "write", author: "Bob private" },
      { subject: "dual", projectId: "a", role: "write", author: "Owner A" },
      { subject: "dual", projectId: "b", role: "read" },
    ];
    const resourceUrl = "https://127.0.0.1:9443/mcp";
    const expectedBasic = "Basic " + Buffer.from("fixture-introspector:" + secret).toString("base64");
    const tokens = new Map();
    const checkedTokens = [];
    async function writeAccess(current) {
      const tmp = accessFile + ".tmp";
      await writeFile(tmp, JSON.stringify({ grants: current }), { mode: 0o600 });
      await rename(tmp, accessFile);
    }
    let issuer;
    let oauthServer;
    let remote;
    async function closeRemote() {
      await Promise.allSettled([...clients].map(client => client.close()));
      clients.clear();
      if (remote) {
        const closing = remote;
        remote = undefined;
        await closing.close();
      }
    }
    async function connect(token, name, projectId) {
      const client = new Client({ name, version: "1.0.0" });
      clients.add(client);
      await client.connect(new StreamableHTTPClientTransport(remote.url, {
        requestInit: { headers: { authorization: "Bearer " + token, ...(projectId ? { "Pwiki-Project": projectId } : {}) } },
      }));
      return client;
    }

    try {
      await writeFile(clientSecretFile, secret + "\n", { mode: 0o600 });
      await writeAccess(grants);
      for (const [project, content] of [[projectA, contentA], [projectB, contentB]]) {
        await mkdir(join(project.sourcePath, "docs"), { recursive: true });
        await writeFile(join(project.sourcePath, sourceFile), content);
      }
      oauthServer = createServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, async (req, res) => {
        if (req.method !== "POST" || req.url !== "/introspect") {
          res.writeHead(404).end();
          return;
        }
        if (req.headers.authorization !== expectedBasic) {
          res.writeHead(401).end();
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const token = form.get("token");
        checkedTokens.push(token);
        const payload = tokens.get(token) ?? { active: false };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(payload));
      });
      oauthServer.listen(0, "127.0.0.1");
      await once(oauthServer, "listening");
      issuer = "https://127.0.0.1:" + oauthServer.address().port;
      const exp = Math.trunc(Date.now() / 1e3) + 300;
      const active = (sub, scope, aud = resourceUrl) => ({ active: true, iss: issuer, aud, sub, scope, exp });
      tokens.set("alice", active("alice", scopes.write));
      tokens.set("alice-read-scope", active("alice", scopes.read));
      tokens.set("viewer", active("viewer", scopes.write)); // write scope cannot bypass read-only ACL.
      tokens.set("bob", active("bob", scopes.write));
      tokens.set("dual", active("dual", scopes.write));
      tokens.set("device", active("viewer", scopes.read));
      tokens.set("wrong-audience", active("alice", scopes.write, "https://other.invalid/mcp"));
      tokens.set("inactive", { active: false });
      tokens.set("expired", { ...active("alice", scopes.write), exp: exp - 600 });
      tokens.set("write-only", active("alice", "pwiki:write"));
      const config = {
        resourceUrl, bindHost: "127.0.0.1", bindPort: 0, refreshIntervalSeconds: 1,
        tls: { certFile, keyFile },
        oauth: { issuer, introspectionUrl: issuer + "/introspect", clientId: "fixture-introspector", clientSecretFile },
        accessFile, projects,
      };

      // Author the fixture decision through the real local SDK, before the
      // remote service takes ownership of that project's data directory.
      const local = new Client({ name: "fixture-editor", version: "1" });
      try {
        await mkdir(projectA.dataDir, { mode: 0o700 });
        await local.connect(new StdioClientTransport({
          command: process.execPath, args: [fileURLToPath(new URL("../../dist/index.js", import.meta.url))],
          cwd: projectA.dataDir, env: { WIKI_HOME: projectA.dataDir, WIKI_SOURCE: projectA.sourcePath },
        }));
        const { sourceId } = await invoke(local, "wiki_status");
        const evidence = await invoke(local, "wiki_context", { source: sourceId, query: "amberorchid", mode: "keyword" });
        const saved = await invoke(local, "wiki_remember", {
          key: "keep-original", decision: "关键词检索保留原文。", citation: evidence.passages[0].citation,
        });
        assert.equal(saved.saved, true);
      } finally {
        await local.close();
      }

      remote = await startRemoteServer(config);
      assert.equal(remote.url.protocol, "https:");
      const metadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", remote.url);
      const metadata = await fetch(metadataUrl);
      assert.equal(metadata.status, 200);
      const metadataBody = await metadata.json();
      assert.equal(metadataBody.resource, resourceUrl);
      assert.deepEqual(metadataBody.authorization_servers, [issuer]);
      assert(metadataBody.scopes_supported.includes(scopes.read));
      const unauthenticated = await fetch(remote.url, {
        method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(unauthenticated.status, 401);
      const challenge = unauthenticated.headers.get("www-authenticate");
      assert.match(challenge, /^Bearer\b/i);
      const advertisedMetadata = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
      assert(advertisedMetadata, "challenge must advertise protected resource metadata");
      assert.equal(new URL(advertisedMetadata).pathname, metadataUrl.pathname);
      await unauthenticated.text();

      for (const token of ["wrong-audience", "inactive", "expired"]) {
        const before = checkedTokens.length;
        await assert.rejects(connect(token, token), { code: 401 });
        assert(checkedTokens.slice(before).includes(token), "must check the presented token at introspection");
      }
      await assert.rejects(connect("write-only", "no-read-scope"), { code: 403 });
      await assert.rejects(connect("dual", "ambiguous-project"), { code: 403 });
      await assert.rejects(connect("alice", "ungranted-project", "b"), { code: 403 });
      const dualA = await connect("dual", "dual-project-a", "a");
      const dualB = await connect("dual", "dual-project-b", "b");
      assert.deepEqual((await invoke(dualA, "wiki_status")).canWrite, true);
      assert.deepEqual((await invoke(dualB, "wiki_status")).canWrite, false);
      assert.equal((await invoke(dualB, "wiki_read_entry", { path: sourceFile })).content, contentB);
      const desktop = await connect("alice", "desktop-agent");
      const other = await connect("bob", "private-project-agent");
      const left = await invoke(desktop, "wiki_read_entry", { path: sourceFile });
      const right = await invoke(other, "wiki_read_entry", { path: sourceFile });
      assert.equal(left.content, contentA);
      assert.equal(right.content, contentB);
      assert.notEqual(left.reference.sourceId, right.reference.sourceId);
      const status = await invoke(desktop, "wiki_status");
      assert(!JSON.stringify(status).includes(root));
      assert.equal(status.deployment, "remote");
      assert.equal(status.capabilities.sourceSelection, false);
      assert.equal(status.capabilities.serverAssignedAuthor, true);
      assert.equal(status.capabilities.checkpoints, true);
      assert.equal(status.capabilities.saveDecisions, false);
      const { tools } = await desktop.listTools();
      assert(tools.find(tool => tool.name === "wiki_context").inputSchema.properties.projectOnly);
      assert(!Object.hasOwn(tools.find(tool => tool.name === "wiki_context").inputSchema.properties, "source"));
      assert(!Object.hasOwn(tools.find(tool => tool.name === "wiki_checkpoint").inputSchema.properties, "author"));
      assert(!tools.some(tool => tool.name === "wiki_remember"));
      assert((await invoke(desktop, "wiki_context", { query: "amberorchid" })).passages.some(
        passage => passage.text.includes("amberorchid"),
      ));
      assert.equal((await invoke(other, "wiki_context", { query: "amberorchid" })).passages.length, 0);
      assert(!(await desktop.listTools()).tools.some(tool => tool.name === "wiki_load"));
      assert(!(await desktop.listTools()).tools.some(tool => tool.name === "wiki_refresh"));
      assert(!(await desktop.listTools()).tools.some(tool => tool.name === "wiki_perspective"));
      await writeFile(join(projectA.sourcePath, "new-import.md"), "# New import\nOpalwinter is ready to index.");
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const result = await invoke(desktop, "wiki_context", { query: "opalwinter" });
        if (result.passages.length) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert((await invoke(desktop, "wiki_context", { query: "opalwinter" })).passages.length);
      assert.equal((await invoke(other, "wiki_context", { query: "opalwinter" })).passages.length, 0);
      await expectDenied(send(desktop, "wiki_read_entry", { path: sourceFile, source: right.reference.sourceId }));
      const write = { ...progress, references: [left.reference] };
      assert((await invoke(desktop, "wiki_checkpoint", write)).saved);
      const consentless = { ...write, id: "unauthorized", previousId: progress.id };
      delete consentless.authorization;
      await expectDenied(send(desktop, "wiki_checkpoint", consentless));
      for (const token of ["viewer", "alice-read-scope"]) {
        const reader = await connect(token, "read-only-agent");
        assert(!(await reader.listTools()).tools.some(tool => tool.name === "wiki_checkpoint"));
        await expectDenied(send(reader, "wiki_checkpoint", { ...write, id: "forbidden", previousId: progress.id }));
        assert.equal((await invoke(reader, "wiki_minutes", { taskId: progress.taskId })).total, 1);
      }

      await closeRemote();
      remote = await startRemoteServer(config);
      const phone = await connect("viewer", "fresh-phone-agent");
      const overview = await invoke(phone, "wiki_context");
      assert.equal(overview.tasks.length, 1);
      assert.equal((await invoke(phone, "wiki_status")).capabilities.checkpoints, false);
      const decisions = await invoke(phone, "wiki_context", { projectOnly: true });
      assert.equal(decisions.sourceId, overview.sourceId);
      assert(decisions.decisions.some(decision => decision.key === "keep-original"));
      assert.equal(decisions.tasks, undefined);
      assert.equal(overview.tasks[0].title, progress.title);
      const taskId = overview.tasks[0].taskId;
      const { checkpoint } = await invoke(phone, "wiki_context", { taskId });
      assert.equal(checkpoint.id, progress.id);
      assert.equal(checkpoint.author, "Alice desktop");
      assert.equal(checkpoint.verified, progress.verified);
      assert.equal(checkpoint.unverified, progress.unverified);
      assert.equal(checkpoint.next, progress.next);
      assert.equal(checkpoint.state, "unchanged");

      const revokedDevice = await connect("device", "device-token");
      assert.equal((await invoke(revokedDevice, "wiki_context", { taskId })).checkpoint.id, progress.id);
      tokens.set("device", { active: false });
      await assert.rejects(send(revokedDevice, "wiki_context", { taskId }), { code: 401 });

      await writeAccess(grants.filter(grant => grant.subject !== "viewer"));
      await assert.rejects(send(phone, "wiki_context", { taskId }), { code: 403 });
      // Removing a grant is not the same as stopping the listener or losing the issuer.
      const stillAllowed = await connect("alice", "still-allowed");
      assert.equal((await invoke(stillAllowed, "wiki_minutes", { taskId })).total, 1);
      // An unavailable ACL fails closed, even for a previously authorized client.
      await rename(accessFile, accessFile + ".off");
      await assert.rejects(send(stillAllowed, "wiki_context", { taskId }), { code: 503 });
      await rename(accessFile + ".off", accessFile);

      await closeRemote();
      const originalBackup = join(root, "original-backup");
      const restoredData = join(root, "new-empty-data");
      await rename(projectA.sourcePath, originalBackup);
      await cp(originalBackup, projectA.sourcePath, { recursive: true });
      await mkdir(restoredData);
      for (const file of ["config.json", ".checkpoints"]) {
        await cp(join(projectA.dataDir, file), join(restoredData, file), { recursive: true });
      }
      assert.deepEqual((await readdir(restoredData)).sort(), [".checkpoints", "config.json"]);
      remote = await startRemoteServer({
        ...config, projects: [{ ...projectA, dataDir: restoredData }, projectB],
      });
      const restored = await connect("alice", "restored-desktop");
      const { checkpoint: recovered } = await invoke(restored, "wiki_context", { taskId });
      assert.equal(recovered.id, progress.id);
      assert.equal(recovered.state, "unchanged");
      assert.equal(recovered.references[0].sourceId, left.reference.sourceId);
      assert.equal((await invoke(restored, "wiki_minutes", { taskId })).total, 1);
      assert((await invoke(restored, "wiki_context", { query: "amberorchid" })).passages.some(
        passage => passage.text.includes("amberorchid"),
      ));
    } finally {
      try {
        await closeRemote();
      } finally {
        if (oauthServer?.listening) {
          await new Promise(resolve => {
            oauthServer.close(resolve);
            oauthServer.closeAllConnections();
          });
        }
        await rm(root, { recursive: true, force: true });
      }
    }
  });
}
