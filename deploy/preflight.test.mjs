import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const command = fileURLToPath(new URL("./preflight.mjs", import.meta.url));
const skipped = typeof process.getuid !== "function" || process.getuid() === 0
  ? "Deploy preflight expects a non-root Linux/WSL user" : false;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pwiki-deploy-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateDir = join(root, "private");
  const sources = join(root, "sources");
  const state = join(root, "state");
  const bin = join(root, "bin");
  for (const dir of [privateDir, join(sources, "notes"), state, bin]) mkdirSync(dir, { recursive: true });
  const cert = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
    "-keyout", join(privateDir, "key.pem"), "-out", join(privateDir, "cert.pem")], { stdio: "ignore" });
  assert.equal(cert.status, 0, "OpenSSL is required for the preflight test");
  const secret = join(privateDir, "idp.secret");
  writeFileSync(secret, "synthetic-SENSITIVE-MARKER\n", { mode: 0o600 });
  writeFileSync(join(privateDir, "access.json"), '{"grants":[]}', { mode: 0o600 });
  const config = {
    resourceUrl: "https://127.0.0.1:9443/mcp",
    tls: { certFile: "/etc/pwiki/cert.pem", keyFile: "/etc/pwiki/key.pem" },
    oauth: { issuer: "https://idp.test/realm", introspectionUrl: "https://idp.test/introspect",
      clientId: "resource", clientSecretFile: "/etc/pwiki/idp.secret" },
    accessFile: "/etc/pwiki/access.json",
    projects: [{ id: "notes", sourcePath: "/srv/pwiki/sources/notes", dataDir: "/srv/pwiki/state/notes" }],
  };
  const save = () => writeFileSync(join(privateDir, "server.json"), JSON.stringify(config));
  const log = join(root, "docker.log");
  writeFileSync(join(bin, "docker"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MOCK_LOG"\n' +
    'printf "synthetic-SENSITIVE-MARKER\\n" >&2\n' +
    '[ "$1" != "${MOCK_FAIL:-}" ]\n', { mode: 0o700 });
  const run = (args = ["--config-only"], extra = {}) => {
    const env = { PATH: bin + ":" + process.env.PATH, PWIKI_UID: String(process.getuid()),
      PWIKI_GID: String(process.getgid()), PWIKI_PRIVATE_DIR: privateDir, PWIKI_SOURCE_DIR: sources,
      PWIKI_DATA_DIR: state, PWIKI_HOST_PORT: "9443", MOCK_LOG: log, ...extra };
    const result = spawnSync(process.execPath, [command, ...args], { env, encoding: "utf8" });
    assert.doesNotMatch(result.stdout + result.stderr, /SENSITIVE-MARKER/u);
    return result;
  };
  save();
  return { config, save, run, state, sources, secret, log };
}

test("valid host config is read-only and does not invoke Docker in config-only mode", { skip: skipped }, t => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 project.*Docker not checked/u);
  assert.equal(existsSync(f.log), false);
  assert.equal(existsSync(join(f.state, "notes")), false);
});

test("preflight only asks Docker to inspect version, image and Compose config", { skip: skipped }, t => {
  const f = fixture(t);
  const pass = f.run([]);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /nothing started/u);
  const lines = readFileSync(f.log, "utf8").trim().split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^version --format/u);
  assert.equal(lines[1], "compose version");
  assert.equal(lines[2], "image inspect pwiki-mcp:local");
  assert.match(lines[3], /^compose -f .*deploy\/compose\.yml config -q$/u);
  const fail = f.run([], { MOCK_FAIL: "image" });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /image not found locally/u);
});

test("rejects unusable ports, path overlaps, wrong certificate, and loose secrets", { skip: skipped }, t => {
  const f = fixture(t);
  function fails(args, message) {
    const result = f.run(["--config-only"], args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
  }
  fails({ PWIKI_HOST_PORT: "abc" }, /must be in/u);
  fails({ PWIKI_HOST_PORT: "8443" }, /match the Compose IPv4 host port/u);
  fails({ PWIKI_DATA_DIR: f.sources }, /must not overlap/u);
  f.config.resourceUrl = "https://mismatch.test/mcp";
  f.save();
  fails({}, /SAN matching/u);
  f.config.resourceUrl = "https://127.0.0.1:9443/mcp";
  f.save();
  chmodSync(f.secret, 0o644);
  fails({}, /clientSecretFile.*only by its owner/u);
});

test("rejects symlink components and overlapping project data paths", { skip: skipped }, t => {
  const f = fixture(t);
  symlinkSync(join(f.state, "missing"), join(f.state, "notes"), "dir");
  const symlink = f.run();
  assert.equal(symlink.status, 1);
  assert.match(symlink.stderr, /must not use symlinks/u);
  f.config.projects[0].dataDir = "/srv/pwiki/state/one";
  mkdirSync(join(f.sources, "second"));
  f.config.projects.push({ id: "second", sourcePath: "/srv/pwiki/sources/second", dataDir: "/srv/pwiki/state/one/two" });
  f.save();
  const nested = f.run();
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /Project source and state directories must not overlap/u);
});
