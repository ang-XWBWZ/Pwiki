#!/usr/bin/env node
// Host-side check only. Never start containers, print Compose's expanded
// configuration, contact an IdP, or open an OAuth secret or TLS private key.
import { spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { isIP } from "node:net";
import { X509Certificate } from "node:crypto";
import { fileURLToPath } from "node:url";

const compose = fileURLToPath(new URL("./compose.yml", import.meta.url));
const env = process.env;
function need(condition, message) {
  if (!condition) throw new Error(message);
}
function checked(action, message) {
  try { return action(); } catch { throw new Error(message); }
}
function inside(root, path) {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}
function disjoint(paths, message) {
  paths.forEach((path, i) => need(!paths.slice(0, i).some(other =>
    inside(path, other) || inside(other, path)), message));
}
function directory(name) {
  need(env[name] && isAbsolute(env[name]), name + " must be an existing absolute directory.");
  return checked(() => {
    const path = realpathSync(env[name]);
    need(statSync(path).isDirectory(), "");
    return path;
  }, name + " is not a readable directory.");
}
function id(value, label, allowZero = false) {
  need(/^(0|[1-9][0-9]{0,9})$/u.test(value) &&
    Number(value) <= 2147483647 && (allowZero || value !== "0"),
  label + (allowZero ? " must be a numeric group ID." : " must be a non-root numeric UID."));
  return Number(value);
}
function pathInMount(value, prefix, root, label, missingAllowed = false, allowRoot = false) {
  if (allowRoot && value === prefix) return { path: root, existing: root };
  need(typeof value === "string" && value.startsWith(prefix + "/"), label + " must be under " + prefix + "/.");
  const parts = value.slice(prefix.length + 1).split("/");
  need(parts.every(part => part && part !== "." && part !== ".." && !/[\\\x00-\x1f]/u.test(part)),
    label + " must use a normal container path.");
  let existing = root;
  for (const part of parts) {
    const next = join(existing, part);
    const info = checked(() => lstatSync(next, { throwIfNoEntry: false }), label + " is unreadable.");
    if (!info) {
      need(missingAllowed, label + " does not exist.");
      break;
    }
    need(!info.isSymbolicLink(), label + " must not use symlinks inside the bind mount.");
    existing = next;
  }
  return { path: join(root, ...parts), existing };
}
function checkDir(path, label, mode = constants.R_OK | constants.X_OK) {
  checked(() => {
    need(statSync(path).isDirectory(), "");
    accessSync(path, mode);
  }, label + " cannot be accessed as a directory by the current host user.");
}
function checkFile(path, label, uid) {
  return checked(() => {
    const info = statSync(path);
    need(info.isFile() && info.size > 0, "");
    if (uid !== undefined) need(info.uid === uid && (info.mode & 0o077) === 0 && (info.mode & 0o400), "");
    accessSync(path, constants.R_OK);
    return info;
  }, label + (uid === undefined
    ? " must be a readable non-empty regular file."
    : " must be a non-empty regular file owned by PWIKI_UID and readable only by its owner (0600 or 0400)."));
}
function https(value, label) {
  const url = checked(() => new URL(value), label + " must be a valid HTTPS URL.");
  need(url.protocol === "https:" && !url.username && !url.password && !url.hash,
    label + " must use HTTPS without embedded credentials or a fragment.");
  return url;
}
function docker(args, message) {
  const result = spawnSync("docker", args, { stdio: "ignore", timeout: 15_000, windowsHide: true });
  need(result.status === 0, message);
}
function run() {
  const configOnly = process.argv[2] === "--config-only";
  need(process.argv.length === (configOnly ? 3 : 2), "Usage: node deploy/preflight.mjs [--config-only]");
  need(typeof process.getuid === "function" && process.getuid() !== 0,
    "Run as a non-root user on the Docker host (Linux or WSL).");
  const uid = id(env.PWIKI_UID ?? "1000", "PWIKI_UID");
  id(env.PWIKI_GID ?? "1000", "PWIKI_GID", true);
  need(process.getuid() === uid, "Run as PWIKI_UID so checks use the container's intended file owner.");
  const port = env.PWIKI_HOST_PORT || "8443";
  need(/^[1-9][0-9]{0,4}$/u.test(port) && Number(port) <= 65535,
    "PWIKI_HOST_PORT must be in 1–65535.");
  const privateDir = directory("PWIKI_PRIVATE_DIR");
  const sources = directory("PWIKI_SOURCE_DIR");
  const state = directory("PWIKI_DATA_DIR");
  disjoint([privateDir, sources, state], "Private, source, and state mounts must not overlap.");
  checkDir(privateDir, "PWIKI_PRIVATE_DIR");
  checkDir(sources, "PWIKI_SOURCE_DIR");
  checkDir(state, "PWIKI_DATA_DIR", constants.R_OK | constants.W_OK | constants.X_OK);

  const configPath = pathInMount("/etc/pwiki/server.json", "/etc/pwiki", privateDir, "server.json").path;
  const info = checkFile(configPath, "server.json");
  need(info.size <= 64 * 1024, "server.json is larger than 64 KiB.");
  const config = checked(() => JSON.parse(readFileSync(configPath, "utf8")), "server.json must contain valid JSON.");
  need(config && typeof config === "object" && !Array.isArray(config), "server.json must contain an object.");
  const resource = https(config.resourceUrl, "resourceUrl");
  need(resource.pathname === "/mcp" && !resource.search && resource.href === config.resourceUrl,
    "resourceUrl must be the canonical HTTPS URL ending in /mcp.");
  if (["127.0.0.1", "[::1]", "localhost"].includes(resource.hostname)) {
    need(resource.hostname !== "[::1]" && (resource.port || "443") === port,
      "Loopback resourceUrl must match the Compose IPv4 host port.");
  }
  need(!https(config.oauth?.issuer, "oauth.issuer").search, "oauth.issuer must not contain a query.");
  https(config.oauth?.introspectionUrl, "oauth.introspectionUrl");
  need(typeof config.oauth?.clientId === "string" && config.oauth.clientId.trim() === config.oauth.clientId
    && config.oauth.clientId.length > 0, "oauth.clientId must be nonempty without surrounding whitespace.");

  function privateFile(value, label, owner) {
    const { path } = pathInMount(value, "/etc/pwiki", privateDir, label);
    checkFile(path, label, owner);
    return path;
  }
  const certFile = privateFile(config.tls?.certFile, "tls.certFile");
  privateFile(config.tls?.keyFile, "tls.keyFile", uid);
  privateFile(config.oauth?.clientSecretFile, "oauth.clientSecretFile", uid);
  privateFile(config.accessFile, "accessFile", uid);
  if (env.PWIKI_CONTAINER_EXTRA_CA) privateFile(env.PWIKI_CONTAINER_EXTRA_CA, "PWIKI_CONTAINER_EXTRA_CA");

  need(statSync(certFile).size <= 1024 * 1024, "tls.certFile is larger than 1 MiB.");
  const cert = checked(() => new X509Certificate(readFileSync(certFile)), "tls.certFile must begin with a valid certificate.");
  const host = resource.hostname.replace(/^\[|\]$/gu, "");
  need(Boolean(isIP(host) ? cert.checkIP(host) : cert.checkHost(host, { subject: "never" })),
    "The first TLS certificate must have a SAN matching resourceUrl.");
  need(Date.now() >= Date.parse(cert.validFrom) && Date.now() < Date.parse(cert.validTo),
    "The first TLS certificate is expired or not yet valid.");

  const projectPaths = [];
  const ids = new Set();
  need(Array.isArray(config.projects) && config.projects.length > 0 && config.projects.length <= 32,
    "server.json needs 1–32 projects.");
  for (const [i, project] of config.projects.entries()) {
    const label = "projects[" + i + "]";
    need(typeof project?.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(project.id)
      && !ids.has(project.id), label + ".id must be valid and unique.");
    ids.add(project.id);
    const source = pathInMount(project.sourcePath, "/srv/pwiki/sources", sources, label + ".sourcePath", false, true);
    const data = pathInMount(project.dataDir, "/srv/pwiki/state", state, label + ".dataDir", true);
    checkDir(source.path, label + ".sourcePath");
    checkDir(data.existing, label + ".dataDir", constants.R_OK | constants.W_OK | constants.X_OK);
    projectPaths.push(realpathSync(source.path),
      join(realpathSync(data.existing), relative(data.existing, data.path)));
  }
  disjoint(projectPaths, "Project source and state directories must not overlap.");
  if (!configOnly) {
    docker(["version", "--format", "{{.Server.Version}}"], "Docker engine unavailable. Start Docker or check daemon permission.");
    docker(["compose", "version"], "Docker Compose v2 is unavailable.");
    docker(["image", "inspect", env.PWIKI_IMAGE || "pwiki-mcp:local"],
      "Gateway image not found locally. Build deploy/Dockerfile or set PWIKI_IMAGE.");
    docker(["compose", "-f", compose, "config", "-q"],
      "Compose could not validate deploy/compose.yml. Check its version and exported variables.");
  }
  console.log("Pwiki preflight passed: " + ids.size + " project(s); " +
    (configOnly ? "Docker not checked." : "Docker and Compose checked; nothing started."));
}
try { run(); }
catch (error) {
  const message = error.code ? "Configuration could not be checked. Verify local files and permissions." : error.message;
  console.error("Pwiki preflight: " + message);
  process.exitCode = 1;
}
