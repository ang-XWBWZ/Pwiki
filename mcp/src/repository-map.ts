import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync, type BigIntStats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { wikiHome, type SourceRef } from "@llangtop/pwiki-core";

/** Repository routing metadata. It is never an authorization grant or a source index. */
export interface RepositoryProject {
  sourceId: string;
  id: string;
  root: string;
  entry: string;
}

type SelectedProject = {
  state: "selected";
  project: RepositoryProject;
  excludedRoots: string[];
  nextCall: { name: "wiki_read_entry"; arguments: { source: string; path: string } };
};
type ProjectRoute = SelectedProject | {
  state: "unbound" | "choose_source" | "unknown_project" | "invalid_map" | "unavailable";
} | {
  state: "choose_project";
  projects: RepositoryProject[];
};

const MAX_MAP_BYTES = 65536;
const key = (p: string) => process.platform === "win32" ? p.toLowerCase() : p;
const within = (p: string, root: string) => root === "" || key(p) === key(root) || key(p).startsWith(key(root) + "/");

export function canonicalRepositoryPath(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && p.length <= 1024 &&
    !/[\\:\x00-\x1f\x7f]/.test(p) &&
    p.split("/").every(part => part !== "" && part !== "." && part !== ".." && !/[ .]$/.test(part));
}

export function ownsProjectPath(project: Pick<RepositoryProject, "root">, excludedRoots: readonly string[], path: string): boolean {
  return canonicalRepositoryPath(path) && within(path, project.root) &&
    !excludedRoots.some(root => within(path, root));
}

export function hasPhysicalPath(source: SourceRef, rel: string, directory: boolean): boolean {
  try {
    // Treat the registered directory as the physical anchor, but never follow a
    // symlink at that directory or anywhere in an explicitly mapped relative path.
    const sourcePath = resolve(source.path);
    if (!lstatSync(sourcePath).isDirectory()) return false;
    const anchor = realpathSync(sourcePath);
    let cursor = anchor;
    for (const part of rel === "" ? [] : rel.split("/")) {
      // Exact spelling avoids case aliases on case-insensitive volumes.
      if (!readdirSync(cursor).includes(part)) return false;
      cursor = join(cursor, part);
      const stat = lstatSync(cursor);
      if (stat.isSymbolicLink()) return false;
    }
    const stat = lstatSync(cursor);
    return (directory ? stat.isDirectory() : stat.isFile()) &&
      relative(anchor, realpathSync(cursor)).split(process.platform === "win32" ? "\\" : "/").join("/") === rel;
  } catch { return false; }
}

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameSnapshot(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.uid === b.uid && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function privateMap(stat: BigIntStats, uid: bigint | undefined, repository = false): boolean {
  return stat.isFile() && stat.nlink === 1n && stat.size <= BigInt(MAX_MAP_BYTES) &&
    (uid === undefined ? repository : stat.uid === uid) &&
    (repository ? uid === undefined || (stat.mode & 0o7133n) === 0n :
      ((stat.mode & 0o7777n) === 0o600n || (stat.mode & 0o7777n) === 0o400n));
}

/** Read bounded routing declarations without executing or authorizing anything.
 * Directory identities and metadata are checked before and after reading the
 * bounded descriptor. Sticky ancestors (e.g. /tmp) are supported; an unsafe
 * writable home itself is not. Same-UID malicious writers are outside this
 * routing feature's trust model, not new ACL principals.
 */
function readMapFile(home: string, repository = false): { raw: string } | "unbound" | "invalid_map" {
  let fd: number | undefined;
  try {
    if (!isAbsolute(home) || resolve(home) !== home) return "invalid_map";
    const file = join(home, repository ? "pwiki.projects.json" : "projects.json");
    // Legacy host files require POSIX private modes. Repository declarations
    // are navigation, not ACLs, and still undergo file identity checks.
    const posix = !!process.geteuid && process.platform !== "win32";
    if (!repository && (!posix || !constants.O_NOFOLLOW)) {
      try { lstatSync(file); } catch (error) { return absent(error) ? "unbound" : "invalid_map"; }
      return "invalid_map";
    }
    // An explicitly loaded, physical repository is the trust anchor for its
    // manifest. A missing manifest does not prevent loading older repositories.
    if (repository) {
      try { lstatSync(file); } catch (error) { return absent(error) ? "unbound" : "invalid_map"; }
    }
    const uid = posix ? BigInt(process.geteuid!()) : undefined;
    const chain: { path: string; stat: BigIntStats }[] = [];
    for (let path = home; ; path = dirname(path)) {
      let stat: BigIntStats;
      try { stat = lstatSync(path, { bigint: true }); } catch (error) {
        return absent(error) ? "unbound" : "invalid_map";
      }
      if (!stat.isDirectory() || stat.isSymbolicLink() ||
          (uid !== undefined && (path === home ? stat.uid !== uid || (stat.mode & 0o022n) !== 0n
            : (stat.mode & 0o022n) !== 0n && (stat.mode & 0o1000n) === 0n))) return "invalid_map";
      chain.push({ path, stat });
      if (repository || dirname(path) === path) break;
    }
    if (realpathSync(home) !== home) return "invalid_map";
    let before: BigIntStats;
    try { before = lstatSync(file, { bigint: true }); } catch (error) {
      return absent(error) ? "unbound" : "invalid_map";
    }
    if (!privateMap(before, uid, repository) || realpathSync(file) !== file) return "invalid_map";
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(fd, { bigint: true });
    const stableChain = () => realpathSync(home) === home && chain.every(item => {
      const now = lstatSync(item.path, { bigint: true });
      return now.isDirectory() && sameIdentity(item.stat, now) &&
        now.uid === item.stat.uid && now.mode === item.stat.mode;
    });
    if (!privateMap(opened, uid, repository) || !sameSnapshot(before, opened) || !stableChain()) return "invalid_map";
    const buffer = Buffer.alloc(MAX_MAP_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, length);
      if (!n) break;
      length += n;
    }
    const final = fstatSync(fd, { bigint: true });
    const current = lstatSync(file, { bigint: true });
    if (length > MAX_MAP_BYTES || BigInt(length) !== final.size || !privateMap(final, uid, repository) ||
        !sameSnapshot(opened, final) || !sameSnapshot(final, current) || !stableChain() ||
        realpathSync(file) !== file) return "invalid_map";
    return { raw: new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)) };
  } catch {
    return "invalid_map";
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* Nothing was written. */ }
  }
}

function parseMap(raw: string): RepositoryProject[] | undefined {
  try {
    if (Buffer.byteLength(raw, "utf8") > MAX_MAP_BYTES) return;
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > 128) return;
    for (const row of rows) {
      if (!row || typeof row !== "object" || Object.keys(row).sort().join(",") !== "entry,id,root,sourceId" ||
          typeof row.sourceId !== "string" || !/^[a-zA-Z0-9_-]{1,512}$/.test(row.sourceId) ||
          typeof row.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(row.id) ||
          !(row.root === "" || canonicalRepositoryPath(row.root)) || !canonicalRepositoryPath(row.entry) ||
          !row.entry.endsWith(".md") || row.entry === row.root || !within(row.entry, row.root)) return;
    }
    const groups = new Map<string, RepositoryProject[]>();
    for (const row of rows as RepositoryProject[]) {
      const group = groups.get(row.sourceId) ?? [];
      if (group.some(other => other.id === row.id || key(other.root) === key(row.root))) return;
      group.push(row);
      groups.set(row.sourceId, group);
    }
    for (const group of groups.values()) {
      for (const row of group) {
        if (group.some(other => row !== other && within(other.root, row.root) && within(row.entry, other.root))) return;
      }
    }
    return rows;
  } catch { return; }
}

function parseRepositoryMap(raw: string, source: SourceRef) {
  try {
    const map = JSON.parse(raw);
    if (!map || Object.keys(map).sort().join(",") !== "projects,version" ||
        map.version !== 1 || !Array.isArray(map.projects) || map.projects.length > 128) return;
    const rows: unknown[] = map.projects;
    if (rows.some(row => !row || typeof row !== "object" ||
        Object.keys(row).sort().join(",") !== "entry,id,root")) return;
    return parseMap(JSON.stringify(rows.map(row => ({ ...(row as object), sourceId: source.id }))));
  } catch { return; }
}

/** A project is explicitly named, even when just one has been mapped. No filesystem search for an entry. */
export function selectProject(source: SourceRef | undefined, projectId?: string, raw = process.env.PWIKI_PROJECT_MAP, home?: string): ProjectRoute {
  if (!source) return { state: "choose_source" };
  const portable = readMapFile(resolve(source.path), true);
  if (portable === "invalid_map") return { state: "invalid_map" };
  let rows: RepositoryProject[] | undefined;
  if (portable !== "unbound") {
    // Canonical declarations follow the repository. Old host registrations
    // may not shadow it, even when an old environment override is still set.
    rows = parseRepositoryMap(portable.raw, source);
  } else if (raw !== undefined) {
    rows = parseMap(raw);
  } else {
    const fromFile = readMapFile(home ?? wikiHome());
    if (typeof fromFile === "string") return { state: fromFile };
    rows = parseMap(fromFile.raw);
  }
  if (!rows) return { state: "invalid_map" };
  const projects = rows.filter(row => row.sourceId === source.id);
  if (!projects.length) return { state: projectId === undefined ? "unbound" : "unknown_project" };
  const project = projectId === undefined ? undefined : projects.find(row => row.id === projectId);
  if (projectId !== undefined && !project) return { state: "unknown_project" };
  if (projectId === undefined) {
    // Return metadata only. A missing/offline mapped entry must be resolved, not guessed.
    return { state: "choose_project", projects };
  }
  if (!project || !hasPhysicalPath(source, project.root, true) || !hasPhysicalPath(source, project.entry, false)) {
    return { state: "unavailable" };
  }
  const excludedRoots = projects.filter(other => other !== project && within(other.root, project.root)).map(other => other.root).sort();
  return { state: "selected", project, excludedRoots,
    nextCall: { name: "wiki_read_entry", arguments: { source: source.id, path: project.entry } } };
}
