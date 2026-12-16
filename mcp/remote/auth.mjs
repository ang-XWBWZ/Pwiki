// RFC 7662 resource-server authorization for Pwiki's HTTPS MCP service.
// Authentication happens at the issuer; this module adds a local project ACL.
import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const TOKEN_LIMIT = 8192;
const INTROSPECTION_LIMIT = 64 * 1024;
const GRANTS_LIMIT = 512 * 1024;
const INTROSPECTION_TIMEOUT = 5000;
const CONTROL = /[\x00-\x1f\x7f]/u;

class AuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "PwikiAuthorizationError";
    this.status = status;
    this.code = code;
  }
}

function invalidToken() {
  return new AuthError(401, "invalid_token", "A valid access token is required.");
}

function upstreamUnavailable() {
  return new AuthError(503, "authorization_unavailable", "Token verification is unavailable.");
}

function grantsUnavailable() {
  return new AuthError(503, "authorization_unavailable", "Project access rules are unavailable.");
}

function accessDenied() {
  return new AuthError(403, "access_denied", "No unique project grant permits this request.");
}

function httpsUrl(value, label) {
  let parsed;
  try {
    if (typeof value !== "string" || value !== value.trim()) throw new TypeError();
    parsed = new URL(value);
  } catch {
    throw new Error(label + " must be a valid HTTPS URL.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
    throw new Error(label + " must be HTTPS and have no credentials or fragment.");
  }
  return parsed;
}

function configPath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || CONTROL.test(value)) {
    throw new Error(label + " must be an absolute file path.");
  }
  return value;
}

function identityText(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    value === value.trim() && !CONTROL.test(value);
}

async function readBoundedFile(path, max, { secret = false } = {}) {
  // Refuse pipes/devices, and don't block when an invalid special file is opened.
  // Deploy ACL updates by writing a new file and renaming it over the old file.
  const handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > max) throw new Error("Invalid file");
    // On Windows use normal filesystem ACLs. On Unix, reject shared write access
    // to both files, and shared read access to the OAuth client secret.
    if (process.platform !== "win32" && (info.mode & (secret ? 0o077 : 0o022))) {
      throw new Error("Unsafe file mode");
    }
    const bytes = Buffer.alloc(max + 1);
    let size = 0;
    while (size <= max) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (bytesRead === 0) return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
      size += bytesRead;
    }
    throw new Error("File too large");
  } finally {
    await handle.close();
  }
}

function readBearer(header) {
  // RFC 6750 §2.1. Reject malformed, duplicate/combined and unbounded headers.
  if (typeof header !== "string" || header.length > TOKEN_LIMIT + 16) throw invalidToken();
  const match = /^Bearer +([A-Za-z0-9._~+/=-]+)$/iu.exec(header);
  if (!match || !/^[A-Za-z0-9._~+/-]+=*$/u.test(match[1]) || match[1].length > TOKEN_LIMIT) {
    throw invalidToken();
  }
  return match[1];
}

// RFC 6749 §2.3.1 applies the HTML form encoding to both components before Basic.
function formComponent(value) {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

async function boundedJson(response) {
  const declared = Number(response.headers.get("content-length"));
  if (!response.body || declared > INTROSPECTION_LIMIT) {
    if (response.body) void response.body.cancel().catch(() => {});
    throw upstreamUnavailable();
  }
  const reader = response.body.getReader();
  try {
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > INTROSPECTION_LIMIT) {
        void reader.cancel().catch(() => {});
        throw upstreamUnavailable();
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } finally {
    reader.releaseLock();
  }
}

/** Build an authorizer once per resource; introspection and project grants are evaluated per request. */
export async function createAuthorizer({ resourceUrl, oauth, accessFile }) {
  const resource = httpsUrl(resourceUrl, "OAuth resource").href;
  const issuerUrl = httpsUrl(oauth?.issuer, "OAuth issuer");
  if (issuerUrl.search) throw new Error("OAuth issuer must have no query.");
  // Issuer identifiers come from discovery, where even a trailing slash is significant.
  const issuer = oauth.issuer;
  const endpoint = httpsUrl(oauth.introspectionUrl, "OAuth introspection endpoint");
  if (!identityText(oauth.clientId, 1024)) throw new Error("OAuth introspection client ID is invalid.");
  const aclPath = configPath(accessFile, "Access rule file");
  const secretPath = configPath(oauth.clientSecretFile, "OAuth client secret file");
  let credentials;
  try {
    // Remove the usual file-final newline, but do not alter intentional spaces.
    const secret = (await readBoundedFile(secretPath, 8192, { secret: true })).replace(/\r?\n$/u, "");
    if (!secret || CONTROL.test(secret)) throw new Error();
    credentials = "Basic " + Buffer.from(formComponent(oauth.clientId) + ":" + formComponent(secret)).toString("base64");
  } catch {
    throw new Error("OAuth client secret file must be readable, private, and contain one nonempty line.");
  }

  async function introspect(token) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: credentials,
          "content-type": "application/x-www-form-urlencoded",
          "cache-control": "no-store",
        },
        body: new URLSearchParams({ token, token_type_hint: "access_token" }),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(INTROSPECTION_TIMEOUT),
      });
      if (!response.ok) {
        if (response.body) void response.body.cancel().catch(() => {});
        throw upstreamUnavailable();
      }
      const data = await boundedJson(response);
      if (data === null || Array.isArray(data) || typeof data !== "object" || typeof data.active !== "boolean") {
        throw upstreamUnavailable();
      }
      return data;
    } catch {
      // Do not return an issuer response, credential, local path or token.
      throw upstreamUnavailable();
    }
  }

  async function loadGrants() {
    try {
      const data = JSON.parse(await readBoundedFile(aclPath, GRANTS_LIMIT));
      if (!Array.isArray(data?.grants) || data.grants.length > 10000) throw new Error();
      const bySubject = new Map();
      for (const grant of data.grants) {
        if (!identityText(grant?.subject, 1024) || !identityText(grant?.projectId, 128) ||
            !["read", "write"].includes(grant?.role) ||
            (grant.author !== undefined && !identityText(grant.author, 80)) ||
            (grant.role === "write" && grant.author === undefined)) {
          throw new Error();
        }
        let projects = bySubject.get(grant.subject);
        if (!projects) bySubject.set(grant.subject, projects = new Map());
        if (projects.has(grant.projectId)) throw new Error();
        projects.set(grant.projectId, grant);
      }
      return bySubject;
    } catch {
      throw grantsUnavailable();
    }
  }

  return async function authorize(authorizationHeader, projectId) {
    if (authorizationHeader === undefined || authorizationHeader === null || authorizationHeader === "") {
      throw new AuthError(401, "missing_token", "A valid access token is required.");
    }
    const data = await introspect(readBearer(authorizationHeader));
    const aud = typeof data.aud === "string" ? [data.aud] : data.aud;
    const now = Date.now() / 1000;
    if (!data.active || data.iss !== issuer || !Array.isArray(aud) ||
        !aud.every(value => typeof value === "string") || !aud.includes(resource) ||
        !identityText(data.sub, 1024) || !Number.isSafeInteger(data.exp) || data.exp <= now ||
        (data.nbf !== undefined && (!Number.isSafeInteger(data.nbf) || data.nbf > now)) ||
        (data.token_type !== undefined && (typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer"))) {
      throw invalidToken();
    }
    const scopes = new Set(typeof data.scope === "string" ? data.scope.split(" ") : []);
    if (!scopes.has("pwiki:read")) {
      throw new AuthError(403, "insufficient_scope", "This request requires the pwiki:read scope.");
    }
    const projects = (await loadGrants()).get(data.sub);
    if (!projects) throw accessDenied();
    const grant = projectId === undefined ?
      (projects.size === 1 ? projects.values().next().value : undefined) : projects.get(projectId);
    if (!grant) throw accessDenied();
    return {
      projectId: grant.projectId,
      canWrite: grant.role === "write" && scopes.has("pwiki:write"),
      author: grant.author,
    };
  };
}
