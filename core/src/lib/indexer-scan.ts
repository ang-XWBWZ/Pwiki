// Scan only source Markdown. A failed read must never be mistaken for a deletion.
import { lstatSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { FileEntry } from "./types.js";
import { parseFileEntry } from "./parser.js";
import { setContent } from "./content-cache.js";

export interface SourceChanges {
  sourceId: string;
  files: number;
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
  changes: { path: string; kind: "added" | "modified" | "removed" }[];
  omitted: number;
}

export function compareEntries(sourceId: string, entries: FileEntry[], previous: Record<string, FileEntry>) {
  const remaining = new Set(Object.keys(previous));
  const updates: FileEntry[] = [];
  const report: SourceChanges = {
    sourceId, files: entries.length, added: 0, modified: 0, removed: 0, unchanged: 0, changes: [], omitted: 0,
  };
  function record(path: string, kind: SourceChanges["changes"][number]["kind"]) {
    report[kind]++;
    if (report.changes.length < 20) report.changes.push({ path, kind });
    else report.omitted++;
  }
  for (const entry of entries) {
    const exists = remaining.delete(entry.relPath);
    if (exists && entry.contentHash && previous[entry.relPath].contentHash === entry.contentHash) {
      report.unchanged++;
      continue;
    }
    updates.push(entry);
    record(entry.relPath, exists ? "modified" : "added");
  }
  for (const path of remaining) record(path, "removed");
  return { report, updates, removed: [...remaining] };
}

export async function scanDir(sourceDir: string, excludeDir?: string, cacheContent = true): Promise<FileEntry[]> {
  const results: FileEntry[] = [];
  async function walk(dir: string): Promise<void> {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const full = resolve(dir, item.name);
      if (item.isDirectory()) {
        if (item.name.startsWith(".") || item.name === "node_modules" || full === excludeDir) continue;
        await walk(full);
      } else if (item.isFile() && item.name.endsWith(".md")) {
        const stat = lstatSync(full);
        if (!stat.isFile()) throw new Error("File changed during indexing. Retry the scan.");
        const text = readFileSync(full, "utf-8");
        const entry = parseFileEntry(sourceDir, full, stat.mtime.toISOString(), text);
        if (!entry) throw new Error(`Could not parse Markdown file: ${item.name}`);
        results.push(entry);
        if (cacheContent) setContent(entry.relPath, text, entry.sourceDir, entry.contentHash);
      }
    }
  }
  await walk(sourceDir);
  return results;
}
