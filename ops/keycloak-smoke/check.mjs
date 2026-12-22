// Disposable local fixture. Never print or persist bearer tokens.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const realm = "pwiki";
const issuerBase = new URL(process.env.PWIKI_KEYCLOAK_PUBLIC);
const issuer = new URL("/realms/" + realm, issuerBase).href;
const resource = new URL(process.env.PWIKI_RESOURCE).href;
const segmented = process.env.PWIKI_NETWORK_LAB === "1";
assert(issuerBase.protocol === "https:" && issuerBase.hostname === (segmented ? "keycloak" : "127.0.0.1"));
assert(new URL(resource).protocol === "https:" && new URL(resource).hostname === (segmented ? "pwiki" : "127.0.0.1"));
const fixture = process.env.PWIKI_KC_FIXTURE;
const privateDir = process.env.PWIKI_PRIVATE_DIR;
const introspector = "pwiki-introspection";
const regularClient = "pwiki-device";
const wrongClient = "pwiki-other-resource";
const username = "fixture-user";
const redirectUri = "http://127.0.0.1:17845/oauth/callback";
const audienceWrong = new URL("/not-mcp", resource).href;
const internalIntrospect = "https://keycloak:8443/realms/" + realm + "/protocol/openid-connect/token/introspect";
const secretPath = join(privateDir, "introspection.secret");
const passwordPath = join(fixture, "password");
const aclPath = join(privateDir, "access.json");
const writeJson = (filename, value) => writeFile(filename, JSON.stringify(value) + "\n", { mode: 0o600 });

function audienceMapper(name, key, value) {
  return {
    name, protocol: "openid-connect", protocolMapper: "oidc-audience-mapper",
    config: { [key]: value, "access.token.claim": "true", "introspection.token.claim": "true" },
  };
}
function client(clientId, audience) {
  return {
    clientId, enabled: true, protocol: "openid-connect", publicClient: true,
    standardFlowEnabled: true, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
    implicitFlowEnabled: false, fullScopeAllowed: false,
    redirectUris: [redirectUri], webOrigins: [],
    attributes: { "pkce.code.challenge.method": "S256" },
    defaultClientScopes: [],
    optionalClientScopes: ["pwiki:read", "pwiki:write"],
    protocolMappers: [
      {
        name: "subject", protocol: "openid-connect", protocolMapper: "oidc-sub-mapper",
        config: { "access.token.claim": "true", "introspection.token.claim": "true" },
      },
      audienceMapper("pwiki resource", "included.custom.audience", audience),
      audienceMapper("introspection client", "included.client.audience", introspector),
    ],
  };
}
async function prepare() {
  const secret = randomBytes(32).toString("hex");
  const password = randomBytes(24).toString("hex");
  await writeFile(secretPath, secret + "\n", { mode: 0o600 });
  await writeFile(passwordPath, password + "\n", { mode: 0o600 });
  const subject = randomUUID();
  await writeJson(join(fixture, "realm.json"), {
    realm, enabled: true, sslRequired: "all", accessTokenLifespan: 300,
    registrationAllowed: false, resetPasswordAllowed: false,
    clientScopes: ["pwiki:read", "pwiki:write"].map(name => ({
      name, protocol: "openid-connect", attributes: { "include.in.token.scope": "true" },
    })),
    clients: [
      client(regularClient, resource), client(wrongClient, audienceWrong),
      {
        clientId: introspector, enabled: true, protocol: "openid-connect", publicClient: false,
        clientAuthenticatorType: "client-secret", secret,
        standardFlowEnabled: false, implicitFlowEnabled: false, directAccessGrantsEnabled: false,
        serviceAccountsEnabled: false, fullScopeAllowed: false,
      },
    ],
    users: [{
      id: subject, username, enabled: true, emailVerified: true,
      firstName: "Fixture", lastName: "User", email: "fixture@example.invalid",
      credentials: [{ type: "password", value: password, temporary: false }], requiredActions: [],
    }],
  });
  await writeJson(join(privateDir, "server.json"), {
    resourceUrl: resource,
    tls: { certFile: "/etc/pwiki/server.crt", keyFile: "/etc/pwiki/server.key" },
    oauth: {
      issuer, introspectionUrl: internalIntrospect, clientId: introspector,
      clientSecretFile: "/etc/pwiki/introspection.secret",
    },
    accessFile: "/etc/pwiki/access.json",
    projects: [{ id: "demo", sourcePath: "/srv/pwiki/sources/project", dataDir: "/srv/pwiki/state/project", allowLegacyCheckpointWrite: true }],
  });
  await writeJson(aclPath, { grants: segmented ? [{ subject, projectId: "demo", role: "write", author: "Network Fixture" }] : [] });
}
function configureUrl(raw, origin = issuerBase.origin) {
  const url = new URL(raw, origin);
  assert(url.protocol === "https:" && url.origin === origin, "unexpected fixture URL origin");
  return url;
}
const request = (url, options) => fetch(url, {
  redirect: "manual", signal: AbortSignal.timeout(5000), ...options,
});
async function tryReady(url, label) {
  for (let attempts = 0; attempts < 120; attempts++) {
    try {
      const res = await request(url);
      if (res.ok) return await res.json();
      await res.body?.cancel();
    } catch {}
    await delay(500);
  }
  throw new Error(label + " did not become ready with verified TLS.");
}
function cookies(jar, res) {
  for (const line of res.headers.getSetCookie()) {
    const cookie = line.split(";", 1)[0];
    const index = cookie.indexOf("=");
    if (index > 0) jar.set(cookie.slice(0, index), cookie);
  }
}
const cookieHeader = jar => [...jar.values()].join("; ");
function decodeFormAction(value) {
  return value.replace(/&(?:amp|quot|#39|#x27|#x26|#38);/g, entity => ({
    "&amp;": "&", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&#x26;": "&", "&#38;": "&",
  })[entity]);
}
async function codeToken(metadata, clientId, scope, password) {
  const auth = configureUrl(metadata.authorization_endpoint);
  const state = randomBytes(16).toString("hex");
  const codeVerifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
  auth.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, state,
    scope, code_challenge_method: "S256", code_challenge: challenge, prompt: "login",
  }).toString();
  const jar = new Map();
  const form = await request(auth);
  cookies(jar, form);
  assert(form.status === 200, "authorization request did not present the disposable login form");
  const html = await form.text();
  const element = html.match(/<form\b[^>]*\bid=["']kc-form-login["'][^>]*>/i)?.[0];
  const action = element?.match(/\baction="([^"]+)"/i)?.[1];
  assert(action, "disposable Keycloak login form action not found");
  const actionUrl = configureUrl(decodeFormAction(action));
  assert(actionUrl.pathname === "/realms/" + realm + "/login-actions/authenticate", "unexpected synthetic login action");
  const login = await request(actionUrl, {
    method: "POST",
    headers: { cookie: cookieHeader(jar), origin: issuerBase.origin, referer: auth.href },
    body: new URLSearchParams({ username, password, credentialId: "" }),
  });
  assert(login.status === 302 || login.status === 303, "synthetic login did not return an authorization callback");
  const callbackLocation = login.headers.get("location");
  await login.body?.cancel();
  const callback = new URL(callbackLocation);
  assert(callback.origin + callback.pathname === redirectUri, "unexpected authorization callback");
  assert(callback.searchParams.get("state") === state, "authorization state did not match");
  assert(!callback.searchParams.get("error") && callback.searchParams.get("code"), "authorization code missing");
  const token = await request(configureUrl(metadata.token_endpoint), {
    method: "POST", body: new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, grant_type: "authorization_code",
      code: callback.searchParams.get("code"), code_verifier: codeVerifier,
    }),
  });
  assert(token.ok, "synthetic authorization-code exchange failed");
  const data = await token.json();
  assert(typeof data.access_token === "string" && data.token_type?.toLowerCase() === "bearer",
    "issuer did not return a bearer access token");
  return data.access_token;
}
async function verify() {
  const password = (await readFile(passwordPath, "utf8")).trim();
  const secret = (await readFile(secretPath, "utf8")).trim();
  const metadata = await tryReady(issuer + "/.well-known/openid-configuration", "Keycloak realm");
  assert(metadata.issuer === issuer, "realm issuer must equal the canonical public issuer");
  assert(metadata.code_challenge_methods_supported?.includes("S256"), "issuer does not advertise S256");
  const prmUrl = new URL("/.well-known/oauth-protected-resource/mcp", resource);
  const prm = await tryReady(prmUrl, "Pwiki resource");
  assert(prm.resource === resource && prm.authorization_servers?.length === 1 &&
    prm.authorization_servers[0] === issuer, "OAuth resource metadata did not point at the test realm");
  let id = 0;
  const rpc = (token, method, params) => request(resource, {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, ...(params ? { params } : {}) }),
  });
  const anonymous = await rpc(undefined, "tools/list");
  assert(anonymous.status === 401 && anonymous.headers.get("www-authenticate")?.includes(prmUrl.href),
    "anonymous discovery did not return the advertised resource metadata challenge");
  await anonymous.body?.cancel();
  const reader = await codeToken(metadata, regularClient, "pwiki:read", password);
  const writer = await codeToken(metadata, regularClient, "pwiki:read pwiki:write", password);
  const wrong = await codeToken(metadata, wrongClient, "pwiki:read", password);
  const verifyIntrospection = async (token, expectedAudience, canWrite) => {
    const res = await request(configureUrl(metadata.introspection_endpoint), {
      method: "POST",
      headers: { authorization: "Basic " + Buffer.from(introspector + ":" + secret).toString("base64") },
      body: new URLSearchParams({ token, token_type_hint: "access_token" }),
    });
    assert(res.ok, "Keycloak rejected the introspection client");
    const value = await res.json();
    const audiences = typeof value.aud === "string" ? [value.aud] : value.aud;
    const scopes = typeof value.scope === "string" ? value.scope.split(" ") : [];
    assert(value.active === true, "Keycloak marked the synthetic token inactive");
    assert(value.iss === issuer, "introspection issuer differs from the canonical realm issuer");
    assert(typeof value.sub === "string", "Keycloak introspection did not return a subject");
    assert(Number.isSafeInteger(value.exp), "Keycloak introspection did not return a valid expiration");
    assert(scopes.includes("pwiki:read") && scopes.includes("pwiki:write") === canWrite,
      "Keycloak introspection did not return the expected Pwiki scopes");
    assert(audiences?.includes(expectedAudience), "Keycloak introspection did not return the expected resource audience");
    assert(audiences.includes(introspector), "Keycloak introspection audience did not include the introspector");
    if (expectedAudience !== resource) assert(!audiences.includes(resource), "negative fixture is not audience-isolated");
    return value.sub;
  };
  const subject = await verifyIntrospection(writer, resource, true);
  assert((await verifyIntrospection(reader, resource, false)) === subject);
  await verifyIntrospection(wrong, audienceWrong, false);
  const publishGrants = async grants => {
    const stage = aclPath + ".new";
    await writeJson(stage, { grants });
    await rename(stage, aclPath);
  };
  await publishGrants([{ subject, projectId: "demo", role: "write", author: "Keycloak Fixture" }]);
  const rpcResult = async (...args) => {
    const res = await rpc(...args);
    assert(res.ok, "authorized MCP request returned HTTP " + res.status);
    const { result } = await res.json();
    assert(result && !result.isError, "authorized MCP request did not return a tool result");
    return result;
  };
  const rpcCall = (token, name, args) => rpcResult(token, "tools/call", { name, arguments: args });
  const wrongResult = await rpc(wrong, "tools/list");
  assert(wrongResult.status === 401, "active token for a different audience reached Pwiki");
  await wrongResult.body?.cancel();
  const readerTools = (await rpcResult(reader, "tools/list")).tools;
  assert(readerTools.some(tool => tool.name === "wiki_read_entry") &&
    !readerTools.some(tool => tool.name === "wiki_checkpoint"), "reader must not get the checkpoint tool");
  const entry = (await rpcCall(reader, "wiki_read_entry", { path: "sample.md" })).structuredContent;
  assert(entry.content.includes("BlueJay") && entry.reference?.contentHash, "reader did not read the bound fixture");
  const checkpoint = {
    taskId: "keycloak-smoke", id: "first", authorization: "user",
    title: "Keycloak smoke", verified: "Fixture read over TLS", next: "Resume from read scope",
    references: [entry.reference],
  };
  const deniedWrite = await rpc(reader, "tools/call", { name: "wiki_checkpoint", arguments: checkpoint });
  if (deniedWrite.ok) {
    const body = await deniedWrite.json();
    assert(body.result?.isError || body.error, "reader was allowed to invoke the hidden write tool");
  } else {
    assert(deniedWrite.status === 403, "unexpected read-only write response");
    await deniedWrite.body?.cancel();
  }
  const saved = (await rpcCall(writer, "wiki_checkpoint", checkpoint)).structuredContent;
  assert(saved.saved === true, "writer failed to save the real Pwiki checkpoint");
  const resumed = (await rpcCall(reader, "wiki_context", { taskId: checkpoint.taskId })).structuredContent;
  assert(resumed.checkpoint?.next === checkpoint.next && resumed.checkpoint?.state === "unchanged",
    "reader could not resume and verify the referenced task");
  await publishGrants([]);
  const revoked = await rpc(writer, "tools/list");
  assert(revoked.status === 403, "Pwiki did not apply ACL revocation on the next request");
  await revoked.body?.cancel();
  console.log("Keycloak 26.8.3 smoke passed: S256 auth code, TLS introspection, audience and scope isolation, M1 handoff, ACL revocation.");
}

async function handoff(stage) {
  assert(segmented);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const password = (await readFile(passwordPath, "utf8")).trim();
  const metadata = await tryReady(issuer + "/.well-known/openid-configuration", "Keycloak realm");
  assert.equal(metadata.issuer, issuer);
  const prm = await tryReady(new URL("/.well-known/oauth-protected-resource/mcp", resource), "Pwiki resource");
  assert.equal(prm.resource, resource);
  assert.deepEqual(prm.authorization_servers, [issuer]);
  const writer = stage !== "resume";
  const token = await codeToken(metadata, regularClient, writer ? "pwiki:read pwiki:write" : "pwiki:read", password);
  const client = new Client({ name: "lab-" + stage, version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { authorization: "Bearer " + token } },
  }));
  try {
    const call = async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args });
      assert(!r.isError && r.structuredContent);
      return r.structuredContent;
    };
    const status = await call("wiki_status");
    assert.equal(status.capabilities.checkpoints, writer);
    const taskId = "network-lab-handoff";
    const common = { taskId, authorization: "user", title: "Distributed handoff" };
    if (stage === "write") {
      const entry = await call("wiki_read_entry", { path: "sample.md" });
      assert.match(entry.content, /BlueJay/);
      assert((await call("wiki_checkpoint", { ...common, id: "laptop", next: "Confirm source on phone", references: [entry.reference] })).saved);
    } else if (stage === "append") {
      const { checkpoint } = await call("wiki_context", { taskId });
      assert.equal(checkpoint.id, "laptop");
      assert.equal(checkpoint.state, "unchanged");
      const entry = await call("wiki_read_entry", { path: "sample.md" });
      assert.match(entry.content, /BlueJay/);
      assert((await call("wiki_checkpoint", { ...common, id: "phone", previousId: "laptop", next: "Resume on second workstation", references: [entry.reference] })).saved);
    } else {
      assert.equal(stage, "resume");
      const { checkpoint } = await call("wiki_context", { taskId });
      assert.equal(checkpoint.id, "phone");
      assert.equal(checkpoint.next, "Resume on second workstation");
      assert.equal(checkpoint.state, "unchanged");
      assert.equal((await call("wiki_minutes", { taskId })).total, 2);
      assert(!(await client.listTools()).tools.some(tool => tool.name === "wiki_checkpoint"));
    }
    console.log(stage + ": TLS, fresh S256 authorization and MCP handoff passed");
  } finally {
    await client.close();
  }
}
if (process.argv[2] === "prepare") await prepare();
else if (process.argv[2] === "verify") await verify();
else if (["write", "append", "resume"].includes(process.argv[2])) await handoff(process.argv[2]);
else throw new Error("Use the smoke.sh launcher.");
