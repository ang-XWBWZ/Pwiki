import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { knowledgeAreasDir, wikiHome } from "../config.js";

export interface KnowledgeAreaSummary {
  /** Canonical area ID without the .md suffix. */
  id: string;
  /** Path relative to the dedicated areas directory. */
  relPath: string;
  bytes: number;
  updatedAt: string;
}

export interface KnowledgeAreaFile extends KnowledgeAreaSummary {
  content: string;
  contentHash: string;
}

export type KnowledgeAreaErrorCode = "INVALID_ID" | "INVALID_FILE" | "IO";

export class KnowledgeAreaError extends Error {
  constructor(
    readonly code: KnowledgeAreaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "KnowledgeAreaError";
  }
}

/**
 * Normalize a user-facing area ID while keeping it safely inside <WIKI_HOME>/areas.
 * Nested IDs such as "ami/dlms" are supported; absolute and parent paths are not.
 */
export function normalizeKnowledgeAreaId(value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area id is required");
  }

  let normalized = value.trim().replace(/\\/g, "/");
  if (normalized.toLowerCase().endsWith(".md")) normalized = normalized.slice(0, -3);
  if (normalized.toLowerCase().endsWith(".md")) {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area id must not contain a repeated .md suffix");
  }

  const parts = normalized.split("/");
  if (parts.length === 0 || parts.some((part) => !part || part === "." || part === "..")) {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area id must be a relative path");
  }

  for (const part of parts) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(part)) {
      throw new KnowledgeAreaError(
        "INVALID_ID",
        "knowledge area id segments may contain letters, numbers, dot, underscore, or hyphen",
      );
    }
  }

  return parts.join("/");
}

export function listKnowledgeAreas(directory?: string): KnowledgeAreaSummary[] {
  if (!existsSync(join(wikiHome(), "areas"))) return [];
  const root = safeRoot();
  const prefix = directory ? normalizeKnowledgeAreaId(directory) : "";
  if (prefix) {
    const path = join(root, prefix);
    assertSafeExistingDirectoryChain(path, root);
    if (!statOrNull(path)) return [];
  }
  return walkAreas(root, prefix).sort((a, b) => a.id.localeCompare(b.id));
}

export function readKnowledgeArea(areaId: string): KnowledgeAreaFile | null {
  const resolved = resolveArea(areaId);
  const stat = statOrNull(resolved.filePath);
  if (!stat) return null;
  assertRegularFile(resolved.filePath, stat);

  try {
    const content = readFileSync(resolved.filePath, "utf-8");
    return toFile(resolved.id, resolved.relPath, content, stat);
  } catch (error) {
    throw ioError(`failed to read knowledge area ${resolved.id}`, error);
  }
}

/**
 * Create or replace one dedicated Markdown area file atomically.
 * This deliberately does not update source indexes, BM25, embeddings, or manifests.
 */
export function writeKnowledgeArea(areaId: string, content: string): KnowledgeAreaFile {
  if (typeof content !== "string") {
    throw new KnowledgeAreaError("IO", "knowledge area content must be a string");
  }

  const resolved = resolveArea(areaId);
  ensureSafeDirectory(dirname(resolved.filePath), resolved.root);

  const existing = statOrNull(resolved.filePath);
  if (existing) assertRegularFile(resolved.filePath, existing);

  const tempPath = join(
    dirname(resolved.filePath),
    `.${resolved.filePath.split(sep).at(-1) ?? "area.md"}.${randomUUID()}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, { encoding: "utf-8", flag: "wx" });
    renameSync(tempPath, resolved.filePath);
  } catch (error) {
    try { if (existsSync(tempPath)) unlinkSync(tempPath); } catch { /* preserve the original error */ }
    throw ioError(`failed to write knowledge area ${resolved.id}`, error);
  }

  const result = readKnowledgeArea(resolved.id);
  if (!result) throw new KnowledgeAreaError("IO", `knowledge area ${resolved.id} was written but could not be read`);
  return result;
}

interface ResolvedArea {
  root: string;
  id: string;
  relPath: string;
  filePath: string;
}

function resolveArea(areaId: string): ResolvedArea {
  const id = normalizeKnowledgeAreaId(areaId);
  const root = safeRoot();
  const filePath = resolve(root, ...id.split("/")) + ".md";
  const relativePath = relative(root, filePath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || relativePath.startsWith(sep)) {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area id must stay inside the areas directory");
  }
  assertSafeExistingDirectoryChain(dirname(filePath), root);
  return {
    root,
    id,
    relPath: relativePath.replace(/\\/g, "/"),
    filePath,
  };
}

function safeRoot(): string {
  let root: string;
  try {
    root = resolve(knowledgeAreasDir());
  } catch (error) {
    throw ioError("failed to access knowledge areas directory", error);
  }
  const stat = statOrNull(root);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new KnowledgeAreaError("INVALID_FILE", "knowledge areas directory is not a normal directory");
  }
  return root;
}

function walkAreas(root: string, prefix: string): KnowledgeAreaSummary[] {
  const current = prefix ? join(root, ...prefix.split("/")) : root;
  const entries = readdirSync(current, { withFileTypes: true });
  const result: KnowledgeAreaSummary[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = join(root, ...relPath.split("/"));
    if (entry.isDirectory()) {
      result.push(...walkAreas(root, relPath));
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const stat = statOrNull(fullPath);
    if (!stat) continue;
    const id = relPath.slice(0, -3);
    try { normalizeKnowledgeAreaId(id); } catch { continue; }
    result.push({
      id,
      relPath: relPath.replace(/\\/g, "/"),
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return result;
}

function assertSafeExistingDirectoryChain(directory: string, root: string): void {
  const relativeDirectory = relative(root, directory);
  if (relativeDirectory === ".." || relativeDirectory.startsWith(`..${sep}`) || relativeDirectory.startsWith(sep)) {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area path must stay inside the areas directory");
  }

  let current = root;
  for (const part of relativeDirectory.split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = statOrNull(current);
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new KnowledgeAreaError("INVALID_FILE", `knowledge area path is not a normal directory: ${current}`);
    }
  }
}

function ensureSafeDirectory(directory: string, root: string): void {
  const relativeDirectory = relative(root, directory);
  if (relativeDirectory === ".." || relativeDirectory.startsWith(`..${sep}`) || relativeDirectory.startsWith(sep)) {
    throw new KnowledgeAreaError("INVALID_ID", "knowledge area path must stay inside the areas directory");
  }

  let current = root;
  for (const part of relativeDirectory.split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = statOrNull(current);
    if (!stat) {
      try {
        mkdirSync(current);
      } catch (error) {
        throw ioError(`failed to create knowledge area directory ${part}`, error);
      }
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new KnowledgeAreaError("INVALID_FILE", `knowledge area path is not a normal directory: ${current}`);
    }
  }
}

function statOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    throw ioError(`failed to inspect knowledge area path ${path}`, error);
  }
}

function assertRegularFile(path: string, stat: Stats): void {
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new KnowledgeAreaError("INVALID_FILE", `knowledge area target is not a normal file: ${path}`);
  }
}

function toFile(id: string, relPath: string, content: string, stat: Stats): KnowledgeAreaFile {
  return {
    id,
    relPath,
    content,
    bytes: Buffer.byteLength(content, "utf-8"),
    updatedAt: stat.mtime.toISOString(),
    contentHash: createHash("sha256").update(content, "utf-8").digest("hex"),
  };
}

function ioError(message: string, error: unknown): KnowledgeAreaError {
  return new KnowledgeAreaError("IO", `${message}: ${error instanceof Error ? error.message : String(error)}`);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
