// Test-only issuer. Uses real MCP SDK discovery from 401, not injected bearer headers.
// All hosts are loopback, including the redirect URI; no browser/login involved.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttps } from "node:https";
import { createServer as reserveTcp } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const fixture = process.env.PWIKI_OAUTH_DISCOVERY_FIXTURE;
const file = fileURLToPath(import.meta.url);

if (!fixture) {
  test("M2 OAuth discovery and code exchange with S256 PKCE (local TLS)", { timeout: 30000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "pwiki-oauth-test-"));
    try {
      // The generated self-signed certificate is trusted solely by this child process.
      const cert = join(root, "localhost.pem");
      const key = join(root, "localhost-key.pem");
      await run("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
        "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert,
      ], { timeout: 8000 });
      const env = { ...process.env, PWIKI_OAUTH_DISCOVERY_FIXTURE: root, NODE_EXTRA_CA_CERTS: cert };
      delete env.NODE_TEST_CONTEXT;
      delete env.NODE_TLS_REJECT_UNAUTHORIZED;
      await run(process.execPath, ["--test", file], { env, timeout: 20000 }).catch(error => {
        assert.fail([error.message, error.stdout, error.stderr].filter(Boolean).join("\n"));
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
} else {
  const require = createRequire(new URL("../../package.json", import.meta.url));
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { UnauthorizedError } = require("@modelcontextprotocol/sdk/client/auth.js");
  const { startRemoteServer } = await import("../server.mjs");

  const loopback = "127.0.0.1";
  const clientId = "pwiki-test-sdk";
  const redirectUrl = "http://127.0.0.1:19477/callback";
  const certFile = join(fixture, "localhost.pem");
  const keyFile = join(fixture, "localhost-key.pem");
  const sha256 = value => createHash("sha256").update(value).digest("base64url");
  const json = (res, status, value) =>
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  async function params(req) {
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    return new URLSearchParams(Buffer.concat(chunks).toString());
  }
  const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  async function unusedPort() {
    const reservation = reserveTcp();
    reservation.listen(0, loopback);
    await once(reservation, "listening");
    const { port } = reservation.address();
    await close(reservation);
    return port;
  }

  test("SDK follows protected-resource and issuer discovery, then presents the exchanged token", { timeout: 15000 }, async () => {
    const accessFile = join(fixture, "access.json");
    const oauthSecretFile = join(fixture, "oauth-secret.txt");
    const sourcePath = join(fixture, "source");
    await mkdir(sourcePath);
    await writeFile(join(sourcePath, "guide.md"), "# Caller evidence\n\nThe SDK obtained a real fixture access token.\n");
    await writeFile(oauthSecretFile, "synthetic-introspector-secret", { mode: 0o600 });
    await writeFile(accessFile, JSON.stringify({
      grants: [{ projectId: "project", subject: "sdk-test-user", role: "read" }],
    }), { mode: 0o600 });
    const accesses = [];
    const codes = new Map();
    const issued = new Map();
    let issuer;
    let resourceUrl;
    let remote;
    const clients = [];
    const oauthServer = createHttps({ cert: await readFile(certFile), key: await readFile(keyFile) }, async (req, res) => {
      const url = new URL(req.url, issuer);
      accesses.push(url.pathname);
      if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
        return json(res, 200, {
          issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
          response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
          token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"],
          scopes_supported: ["pwiki:read"],
        });
      }
      if (req.method === "GET" && url.pathname === "/authorize") {
        const query = url.searchParams;
        if (query.get("client_id") !== clientId || query.get("redirect_uri") !== redirectUrl ||
            query.get("resource") !== resourceUrl || query.get("response_type") !== "code" ||
            query.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(query.get("code_challenge") ?? "") ||
            !query.get("state") || query.get("scope") !== "pwiki:read") {
          return json(res, 400, { error: "invalid_request" });
        }
        const code = randomUUID();
        codes.set(code, query.get("code_challenge"));
        const callback = new URL(redirectUrl);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", query.get("state"));
        res.writeHead(302, { Location: callback.href }).end();
        return;
      }
      if (req.method === "POST" && url.pathname === "/token") {
        const form = await params(req);
        const code = form.get("code");
        if (form.get("client_id") !== clientId || form.get("redirect_uri") !== redirectUrl ||
            form.get("resource") !== resourceUrl || form.get("grant_type") !== "authorization_code" ||
            !codes.has(code) || codes.get(code) !== sha256(form.get("code_verifier") ?? "")) {
          return json(res, 400, { error: "invalid_grant" });
        }
        codes.delete(code);
        const token = randomUUID();
        issued.set(token, {
          active: true, iss: issuer, aud: resourceUrl, sub: "sdk-test-user", scope: "pwiki:read",
          exp: Math.floor(Date.now() / 1000) + 300, token_type: "Bearer",
        });
        return json(res, 200, { access_token: token, token_type: "Bearer", expires_in: 300 });
      }
      if (req.method === "POST" && url.pathname === "/introspect") {
        if (req.headers.authorization !== "Basic " + Buffer.from("fixture:synthetic-introspector-secret").toString("base64")) {
          return json(res, 401, { error: "invalid_client" });
        }
        const form = await params(req);
        return json(res, 200, issued.get(form.get("token")) ?? { active: false });
      }
      return json(res, 404, { error: "not_found" });
    });
    try {
      oauthServer.listen(0, loopback);
      await once(oauthServer, "listening");
      issuer = "https://" + loopback + ":" + oauthServer.address().port;
      // Match advertised OAuth resource to the actual transport URL to exercise SDK validation.
      for (let attempt = 0; ; attempt++) {
        const bindPort = await unusedPort();
        resourceUrl = "https://" + loopback + ":" + bindPort + "/mcp";
        try {
          remote = await startRemoteServer({
            resourceUrl, bindHost: loopback, bindPort, tls: { certFile, keyFile },
            oauth: { issuer, introspectionUrl: issuer + "/introspect", clientId: "fixture", clientSecretFile: oauthSecretFile },
            accessFile, projects: [{ id: "project", dataDir: join(fixture, "data"), sourcePath }],
          });
          break;
        } catch (error) {
          if (error.code !== "EADDRINUSE" || attempt === 2) throw error;
        }
      }
      let verifier, tokens, authorizationUrl, discovery;
      const state = randomUUID();
      const provider = {
        redirectUrl, clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: "none" },
        state: () => state,
        clientInformation: () => ({ client_id: clientId }),
        tokens: () => tokens,
        saveTokens(value) { tokens = value; },
        saveCodeVerifier(value) { verifier = value; },
        codeVerifier: () => verifier,
        redirectToAuthorization(value) { authorizationUrl = value; },
        saveDiscoveryState(value) { discovery = value; },
        discoveryState: () => discovery,
      };
      const first = new Client({ name: "pkce-test", version: "1.0.0" });
      clients.push(first);
      const transport = new StreamableHTTPClientTransport(remote.url, { authProvider: provider });
      await assert.rejects(first.connect(transport), UnauthorizedError);
      assert.equal(discovery.resourceMetadata.resource, resourceUrl);
      assert.equal(discovery.authorizationServerUrl, issuer);
      assert(accesses.includes("/.well-known/oauth-authorization-server"));
      assert.equal(authorizationUrl.origin, issuer);
      assert.equal(authorizationUrl.searchParams.get("code_challenge"), sha256(verifier));
      assert.notEqual(authorizationUrl.searchParams.get("code_challenge"), verifier);

      // Simulate consenting at the issuer; do not visit or open the redirect URI.
      const consent = await fetch(authorizationUrl, { redirect: "manual" });
      assert.equal(consent.status, 302);
      const callback = new URL(consent.headers.get("location"));
      await consent.text();
      assert.equal(callback.origin + callback.pathname, redirectUrl);
      assert.equal(callback.searchParams.get("state"), state);
      await transport.finishAuth(callback.searchParams.get("code"));
      assert(issued.has(tokens.access_token));
      assert.equal(codes.size, 0);

      const connected = new Client({ name: "pkce-test", version: "1.0.0" });
      clients.push(connected);
      await connected.connect(new StreamableHTTPClientTransport(remote.url, { authProvider: provider }));
      const response = await connected.callTool({ name: "wiki_read_entry", arguments: { path: "guide.md" } });
      assert(!response.isError, JSON.stringify(response.content));
      assert.match(response.structuredContent.content, /fixture access token/);
      assert(accesses.includes("/token") && accesses.includes("/introspect"));
    } finally {
      await Promise.allSettled(clients.map(client => client.close()));
      try {
        if (remote) await remote.close();
      } finally {
        if (oauthServer.listening) await close(oauthServer);
      }
    }
  });
}
