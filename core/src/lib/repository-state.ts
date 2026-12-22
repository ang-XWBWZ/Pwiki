import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SourceRef } from "./types.js";

/** Derived indexes never live here; this is the selected repository's portable state. */
export function repositoryState(source: SourceRef, parts: readonly string[], create = false): string | undefined {
  let path = resolve(source.path);
  const uid = process.geteuid?.();
  const safeDirectory = (dir: string, privateDir: boolean) => {
    const s = lstatSync(dir, {throwIfNoEntry: false});
    if (!s) return false;
    if (!s.isDirectory() || (uid !== undefined && (s.uid !== uid || (s.mode & (privateDir ? 0o077 : 0o022)))))
      throw new Error("Repository state requires owner-controlled directories.");
    return true;
  };
  if (!create && !lstatSync(join(path, ".pwiki"), {throwIfNoEntry: false})) return;
  if (!safeDirectory(path, false) || realpathSync(path) !== path) throw new Error("Repository requires a physical root.");
  for (const name of [".pwiki", ...parts]) {
    if (!/^[a-z0-9-]+$/.test(name) && name !== ".pwiki") throw new Error("Invalid repository state directory.");
    path = join(path, name);
    if (!safeDirectory(path, true)) {
      if (!create) return;
      try { mkdirSync(path, {mode: 0o700}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      if (!safeDirectory(path, true)) throw new Error("Repository state directory disappeared.");
    }
  }
  return path;
}
