// Trusted local editor only. No MCP tool or remote authorization is defined here.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { posix, resolve, join, dirname } from "node:path";
import { constants, lstatSync, realpathSync, openSync, fstatSync, closeSync, readFileSync, readSync,
  mkdtempSync, renameSync, rmSync, writeFileSync, fsyncSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { selectProject, ownsProjectPath } from "../dist/repository-map.js";

const requireCore = createRequire(new URL(import.meta.resolve("@llangtop/pwiki-core")));
const { unified } = await import(pathToFileURL(requireCore.resolve("unified")).href);
const { default: remarkParse } = await import(pathToFileURL(requireCore.resolve("remark-parse")).href);
const parser = unified().use(remarkParse);
const hash = value => createHash("sha256").update(value).digest("hex");
const fingerprint = value => hash(JSON.stringify(value));
const maxBytes = 512 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const normalText = text => typeof text === "string" && text.isWellFormed() && !text.includes("\0") &&
  Buffer.byteLength(text) <= maxBytes;
class Stop extends Error {
  constructor(state) { super(state); this.state = state; }
}
function requireThat(condition, state) { if (!condition) throw new Stop(state); }

export function validatePlan(plan) {
  requireThat(plan && typeof plan === "object" && !Array.isArray(plan) &&
    Object.keys(plan).every(k => ["sourceId", "projectId", "target", "hub", "label", "after"].includes(k)) &&
    typeof plan.sourceId === "string" && typeof plan.projectId === "string" &&
    typeof plan.target === "string" && plan.target.endsWith(".md") &&
    (plan.hub === undefined || (typeof plan.hub === "string" && plan.hub.endsWith(".md"))) &&
    typeof plan.label === "string" && /^[\p{L}\p{N} ._–-]{1,100}$/u.test(plan.label) &&
    normalText(plan.after) && plan.after.trim().length > 0, "invalid_plan");
}

// Physical anchor & exact path. Realpath equality rejects symlink aliases even when
// the link would stay in-bounds. Hardlinks and special files are not editable.
function checkedPath(source, relative) {
  const root = resolve(source.path);
  const file = resolve(root, ...relative.split("/"));
  requireThat(root === realpathSync(root) && lstatSync(root).isDirectory(), "unsafe_repository");
  requireThat(file.startsWith(root.endsWith("/") ? root : root + "/"), "unsafe_path");
  let cursor = root;
  const parts = relative.split("/");
  for (let i = 0; i < parts.length; ++i) {
    cursor = join(cursor, parts[i]);
    const stat = lstatSync(cursor);
    requireThat(i === parts.length - 1 ? stat.isFile() : stat.isDirectory(), "unsafe_path");
  }
  requireThat(realpathSync(file) === file, "unsafe_path");
  return file;
}
function identity(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.uid, stat.gid, stat.nlink,
    stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(":");
}
function snapshot(source, relative) {
  let fd;
  try {
    const path = checkedPath(source, relative);
    const before = lstatSync(path, { bigint: true });
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd, { bigint: true });
    requireThat(stat.isFile() && stat.nlink === 1n && identity(stat) === identity(before) &&
      stat.size <= BigInt(maxBytes) && stat.uid === BigInt(process.getuid()) &&
      (stat.mode & 0o7000n) === 0n, "unsafe_file");
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let length = 0, count;
    while (length < buffer.length && (count = readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += count;
    const raw = buffer.subarray(0, length);
    requireThat(raw.length === Number(stat.size) && identity(stat) === identity(fstatSync(fd, { bigint: true })) &&
      identity(stat) === identity(lstatSync(checkedPath(source, relative), { bigint: true })), "file_changed");
    const content = decoder.decode(raw);
    requireThat(normalText(content), "invalid_markdown");
    return { path: relative, content, revision: hash(raw), identity: identity(stat) };
  } catch (error) {
    if (error instanceof Stop) throw error;
    throw new Stop(error?.code === "ENOENT" ? "missing_file" : "unreadable_file");
  } finally { if (fd !== undefined) closeSync(fd); }
}

function markdownBody(content) {
  const open = /^\uFEFF?---[ \t]*\r?\n/.exec(content);
  if (!open) return content;
  const close = /^---[ \t]*\r?$/gm;
  close.lastIndex = open[0].length;
  const end = close.exec(content);
  requireThat(end !== null, "review_navigation_syntax");
  return content.slice(end.index + end[0].length);
}
function linkedPaths(content, file) {
  const refs = new Map(), urls = [];
  function visit(node) {
    if (node.type === "definition" && !refs.has(node.identifier)) refs.set(node.identifier, node.url);
    if (node.type === "link" || node.type === "linkReference") urls.push(node);
    for (const child of node.children ?? []) visit(child);
  }
  visit(parser.parse(markdownBody(content)));
  const paths = new Set();
  for (const node of urls) {
    const url = node.type === "link" ? node.url : refs.get(node.identifier);
    if (!url || /^(?:\/|#|[a-z][a-z0-9+.-]*:)/i.test(url)) continue;
    try {
      const path = decodeURIComponent(url.split(/[?#]/)[0]);
      if (!path || /[\\:\x00-\x1f\x7f]/.test(path) || path.startsWith("/")) continue;
      const dest = posix.normalize(posix.join(posix.dirname(file), path));
      if (!dest.startsWith("../") && dest !== "..") paths.add(dest);
    } catch { /* malformed destination is never considered reachable */ }
  }
  return paths;
}
function appendLink(old, navigation, target, label) {
  requireThat(!/\[\[|<a\s/i.test(old), "review_navigation_syntax");
  const relative = posix.relative(posix.dirname(navigation), target).split("/")
    .map(s => encodeURIComponent(s).replace(/[()]/g, c => c === "(" ? "%28" : "%29")).join("/");
  const eol = old.includes("\r\n") ? "\r\n" : "\n";
  const separator = old.endsWith(eol + eol) ? "" : old.endsWith(eol) ? eol : eol + eol;
  const content = old + separator + "- [" + label + "](" + relative + ")" + eol;
  requireThat(normalText(content) && linkedPaths(content, navigation).has(target), "review_navigation_syntax");
  return content;
}

export function prepare(source, plan) {
  validatePlan(plan);
  requireThat(source?.id === plan.sourceId, "unknown_repository");
  const route = selectProject(source, plan.projectId);
  requireThat(route.state === "selected", route.state);
  const { project, excludedRoots } = route;
  const nav = plan.hub ?? project.entry;
  requireThat(ownsProjectPath(project, excludedRoots, plan.target) && ownsProjectPath(project, excludedRoots, nav) &&
    plan.target !== nav && plan.target !== project.entry, "outside_project");
  const entry = snapshot(source, project.entry);
  const entryLinks = linkedPaths(entry.content, entry.path);
  requireThat(nav === entry.path || entryLinks.has(nav), "hub_not_reachable");
  const body = snapshot(source, plan.target);
  const navigation = nav === entry.path ? entry : snapshot(source, nav);
  const isLinked = entryLinks.has(body.path) || linkedPaths(navigation.content, nav).has(body.path);
  let nextNavigation = navigation.content;
  if (!isLinked) {
    requireThat(!/\[\[|<a\s/i.test(entry.content), "review_navigation_syntax");
    nextNavigation = appendLink(navigation.content, nav, body.path, plan.label);
  }
  const changes = [
    { before: body, after: plan.after },
    { before: navigation, after: nextNavigation },
  ].filter(change => change.before.content !== change.after);
  const token = fingerprint({ source, project, excludedRoots, label: plan.label, entry, body, navigation,
    after: plan.after, nextNavigation });
  return { source, project, excludedRoots, entry, body, navigation, token, changes };
}
function confirmRoute(source, prepared) {
  const current = selectProject(source, prepared.project.id);
  requireThat(current.state === "selected" &&
    current.project.sourceId === prepared.project.sourceId &&
    current.project.id === prepared.project.id &&
    current.project.root === prepared.project.root &&
    current.project.entry === prepared.project.entry &&
    JSON.stringify(current.excludedRoots) === JSON.stringify(prepared.excludedRoots), "project_route_changed");
}
function publicPreview(prepared) {
  return { state: prepared.changes.length ? "preview" : "reachable", token: prepared.token,
    sourceId: prepared.source.id, projectId: prepared.project.id, entry: prepared.entry.path,
    bodyRevision: prepared.body.revision, navigationRevision: prepared.navigation.revision,
    entryRevision: prepared.entry.revision,
    changes: prepared.changes.map(({before, after}) =>
      ({ path: before.path, revision: before.revision, before: before.content, after })),
    writes: [], refreshRequired: false };
}
export function preview(source, plan) {
  try { return publicPreview(prepare(source, plan)); }
  catch (error) { return { state: error instanceof Stop ? error.state : "unavailable", writes: [] }; }
}

// Linux GNU cp explicitly preserves ownership, mode (including ACL), and xattrs;
// fail closed on preservation failure. Temporary files remain private until rename.
// The revision check and lock coordinate cooperating Pwiki writers, not a malicious
// local editor changing file/directory identities between OS calls.
function replace(source, change) {
  const { before, after } = change;
  requireThat(snapshot(source, before.path).identity === before.identity, "file_changed");
  const path = checkedPath(source, before.path);
  requireThat((lstatSync(path).mode & 0o200) !== 0, "readonly_file");
  const directory = mkdtempSync(join(dirname(path), ".pwiki-curate-"));
  const temporary = join(directory, "replacement");
  try {
    execFileSync("/usr/bin/cp", ["--no-dereference", "--preserve=mode,ownership,xattr", "--no-target-directory", "--", path, temporary],
      { stdio: "ignore" });
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW);
    try { writeFileSync(fd, after, "utf-8"); fsyncSync(fd); } finally { closeSync(fd); }
    const target = snapshot(source, before.path);
    requireThat(target.identity === before.identity && target.revision === before.revision, "file_changed");
    requireThat(lstatSync(temporary).isFile() && hash(readFileSync(temporary)) === hash(after), "write_failed");
    renameSync(temporary, path);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

// Caller MUST hold the workspace lock for apply. Before *each* write, check
// prior observation, in particular an entry->hub link changed during body write.
export async function applyPrepared(source, plan, token, write = replace) {
  const writes = [];
  try {
    const prepared = prepare(source, plan);
    if (!prepared.changes.length) return publicPreview(prepared);
    requireThat(prepared.token === token, "preview_changed");
    for (const change of prepared.changes) {
      confirmRoute(source, prepared);
      const entry = snapshot(source, prepared.entry.path);
      requireThat(entry.identity === prepared.entry.identity, "entry_changed");
      const before = snapshot(source, change.before.path);
      requireThat(before.identity === change.before.identity && before.revision === change.before.revision, "file_changed");
      await write(source, change);
      writes.push(change.before.path);
      requireThat(snapshot(source, change.before.path).content === change.after, "readback_changed");
    }
    confirmRoute(source, prepared);
    const final = prepare(source, plan);
    requireThat(final.changes.length === 0, "readback_changed");
    return { state: "reachable", sourceId: source.id, projectId: plan.projectId, entry: final.entry.path,
      bodyRevision: final.body.revision, navigationRevision: final.navigation.revision,
      entryRevision: final.entry.revision, writes, refreshRequired: writes.length > 0 };
  } catch (error) {
    // Any unexpected write error could happen after rename. Do not claim nothing
    // written. Read the exact desired body and navigation in a fresh observation.
    const reason = error instanceof Stop ? error.state : "write_or_review_failed";
    let observed;
    try {
      if (reason === "project_route_changed") throw new Stop(reason);
      const current = prepare(source, plan);
      observed = { bodyMatches: current.body.content === plan.after,
        navigationMatches: !current.changes.some(c => c.before.path === current.navigation.path),
        bodyRevision: current.body.revision, navigationRevision: current.navigation.revision };
    } catch { /* missing/changed evidence; no claim of completion */ }
    const bodySaved = writes.includes(plan.target) || observed?.bodyMatches;
    return { state: bodySaved ? "navigation_pending" : reason, reason, writes,
      observed, refreshRequired: writes.length > 0 || !!bodySaved || reason === "write_or_review_failed" };
  }
}
