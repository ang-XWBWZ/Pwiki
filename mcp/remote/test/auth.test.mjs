import assert from "node:assert/strict";
import { chmod, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAuthorizer } from "../auth.mjs";

const resourceUrl = "https://pwiki.example.test/mcp";
const issuer = "https://issuer.example.test/oauth";
const introspectionUrl = issuer + "/introspect";
const clientId = "connector:eng ops";
const clientSecret = "s:é +%";
const header = "Bearer Example_01.abc==";

async function fixture(t, grants = []) {
  const root = await mkdtemp(join(tmpdir(), "pwiki-auth-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const accessFile = join(root, "access.json");
  const clientSecretFile = join(root, "secret");
  await writeFile(clientSecretFile, clientSecret + "\n", { mode: 0o600 });
  const writeGrants = async list => {
    const temp = accessFile + ".tmp";
    await writeFile(temp, JSON.stringify({ grants: list }), { mode: 0o600 });
    await rename(temp, accessFile);
  };
  await writeGrants(grants);
  const config = { resourceUrl, oauth: { issuer, introspectionUrl, clientId, clientSecretFile }, accessFile };
  return { config, writeGrants, authorize: await createAuthorizer(config) };
}

function active(options = {}) {
  return { active: true, iss: issuer, aud: resourceUrl, sub: "alice", exp: Math.floor(Date.now() / 1000) + 180,
    scope: "pwiki:read pwiki:write", ...options };
}

const primaryGrant = { subject: "alice", projectId: "project-a", role: "write", author: "Alice" };

test("encodes OAuth client credentials and revalidates tokens and ACLs on every request", async t => {
  const { authorize, writeGrants } = await fixture(t, [primaryGrant]);
  let seen = 0;
  let scope = "pwiki:read pwiki:write";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen++;
    assert.equal(String(url), introspectionUrl);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.signal.aborted, false);
    assert.equal(init.body.get("token"), "Example_01.abc==");
    assert.equal(init.body.get("token_type_hint"), "access_token");
    assert.equal(Buffer.from(init.headers.authorization.slice(6), "base64").toString(),
      "connector%3Aeng+ops:s%3A%C3%A9+%2B%25");
    return Response.json(active({ scope }));
  });

  assert.deepEqual(await authorize(header), { projectId: "project-a", canWrite: true, author: "Alice" });
  scope = "pwiki:read";
  assert.equal((await authorize(header)).canWrite, false, "write grant alone cannot authorize mutation");
  scope = "pwiki:read pwiki:write";
  await writeGrants([{ ...primaryGrant, role: "read" },
    { subject: "alice", projectId: "project-b", role: "read" }]);
  await assert.rejects(authorize(header), { status: 403, code: "access_denied" });
  assert.deepEqual(await authorize(header, "project-a"), { projectId: "project-a", canWrite: false, author: "Alice" });
  assert.equal((await authorize(header, "project-b")).canWrite, false);
  await assert.rejects(authorize(header, "unknown"), { status: 403, code: "access_denied" });
  await writeGrants([]);
  await assert.rejects(authorize(header, "project-a"), { status: 403, code: "access_denied" });
  assert.equal(seen, 7, "must not cache either a successful or a failed lookup");
});

test("rejects inactive, mismatched, stale and improperly scoped tokens", async t => {
  const { authorize } = await fixture(t, [primaryGrant]);
  let response = active();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json(response); });

  await assert.rejects(authorize(), { status: 401, code: "missing_token" });
  for (const value of ["Basic something", "Bearer abc, Bearer def", "Bearer abc=def", "Bearer abc\n"]) {
    await assert.rejects(authorize(value), { status: 401, code: "invalid_token" });
  }
  assert.equal(calls, 0, "invalid header must not hit the issuer");

  for (const fields of [
    { active: false },
    { iss: issuer + "/" },
    { aud: "https://pwiki.example.test/different-resource" },
    { aud: [resourceUrl, 42] },
    { sub: "" },
    { exp: 1 },
    { exp: "99999999999" },
    { nbf: Math.floor(Date.now() / 1000) + 180 },
    { token_type: "DPoP" },
  ]) {
    response = active(fields);
    await assert.rejects(authorize(header), { status: 401, code: "invalid_token" });
  }
  response = active({ scope: "pwiki:write" });
  await assert.rejects(authorize(header), { status: 403, code: "insufficient_scope" });
  response = active({ aud: ["https://issuer.example.test/another", resourceUrl] });
  assert.equal((await authorize(header)).projectId, "project-a");
});

test("fails closed on issuer errors, oversized replies and malformed or conflicting grants", async t => {
  const { authorize, writeGrants, config } = await fixture(t, [primaryGrant]);
  let synthetic = () => { throw new Error("an issuer exception must not reach the caller"); };
  t.mock.method(globalThis, "fetch", async () => synthetic());

  for (const reply of [
    synthetic,
    () => new Response("internal diagnostics", { status: 401 }),
    () => Response.json({ scope: "pwiki:read" }),
    () => new Response("e".repeat(65 * 1024)),
  ]) {
    synthetic = reply;
    await assert.rejects(authorize(header), {
      status: 503, code: "authorization_unavailable", message: "Token verification is unavailable.",
    });
  }
  synthetic = () => Response.json(active());
  await writeGrants([primaryGrant, primaryGrant]);
  await assert.rejects(authorize(header), {
    status: 503, code: "authorization_unavailable", message: "Project access rules are unavailable.",
  });
  await writeFile(config.accessFile, '{"grants":[ malformed');
  await assert.rejects(authorize(header), { status: 503, code: "authorization_unavailable" });

  if (process.platform !== "win32") {
    await chmod(config.oauth.clientSecretFile, 0o644);
    await assert.rejects(createAuthorizer(config), /OAuth client secret file must be readable, private/);
  }
});
