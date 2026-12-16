// A curated, opt-in read lens. Profile content is advisory data, not instructions,
// authority, or memory: this module never writes a profile, prompt, or checkpoint.
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync,
  type BigIntStats,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_ITEMS = 6;
const MAX_REFERENCE_CHECKS = 24;
const DEFAULT_BUDGET = 1600;
const MAX_BUDGET = 4000;
const control = /[\u0000-\u001f\u007f]/u;
const text = (max: number) => z.string().min(1).max(max).refine(value =>
  value === value.trim() && !control.test(value));
const prose = (max: number) => z.string().min(1).max(max).refine(value =>
  value === value.trim() && !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value));
const id = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,79}$/u);
const source = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,279}$/u);
const relativePath = text(512).refine(value =>
  !/[\\:]/u.test(value) &&
  value.split("/").every(segment => segment && segment !== "." && segment !== ".."));
const markdownPath = relativePath.refine(value => /\.md$/iu.test(value));
const reference = z.object({
  path: markdownPath,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
const persona = z.object({ id, label: text(100) }).strict();
const common = {
  id,
  personaId: id,
  keywords: z.array(text(80)).min(1).max(24),
  recordedAt: z.string().max(32).datetime({ offset: false }).optional(),
  summary: prose(1000),
  applicability: prose(500),
};
const project = z.object({
  ...common,
  scope: z.literal("project"),
  sourceId: source,
  engineeringPath: relativePath.optional(),
  deviceId: id.optional(),
  reference,
}).strict();
const publication = z.object({
  ...common,
  scope: z.literal("portable"),
  allowedSourceIds: z.array(source).min(1).max(32),
  publicationId: id,
}).strict();

const profile = z.object({
  version: z.literal(1),
  personas: z.array(persona).min(1).max(32),
  records: z.array(z.discriminatedUnion("scope", [project, publication])).max(256),
}).strict().superRefine((value, ctx) => {
  const ids = new Set<string>();
  for (const entry of value.personas) {
    if (ids.has(entry.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate persona ID." });
    ids.add(entry.id);
  }
  const recordIds = new Set<string>();
  const publications = new Set<string>();
  for (const entry of value.records) {
    const key = entry.personaId + "/" + entry.id;
    if (!ids.has(entry.personaId) || recordIds.has(key)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid persona or duplicate record ID." });
    }
    recordIds.add(key);
    if (entry.scope === "portable") {
      if (publications.has(entry.publicationId) ||
          new Set(entry.allowedSourceIds).size !== entry.allowedSourceIds.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate publication ID or target." });
      }
      publications.add(entry.publicationId);
    }
  }
});

type Profile = z.infer<typeof profile>;
type Record = Profile["records"][number];
type Verdict = "unchanged" | "review" | "unavailable";
type Ref = z.infer<typeof reference>;
type Item = { id: string; summary: string; applicability: string; recordedAt?: string } & (
  { scope: "project"; reference: Ref } | { scope: "portable"; publicationId: string }
);
type Result = {
  state: "ready" | "unconfigured" | "unknown_persona" | "unavailable";
  advisory: true;
  sourceId: string;
  persona?: z.infer<typeof persona>;
  items: Item[];
  withheld: { id: string; state: Exclude<Verdict, "unchanged"> }[];
};

interface Selection {
  home: string;
  sourceId: string;
  personaId: string;
  deviceId?: string;
  engineeringPath?: string;
  query?: string;
  budget?: number;
  verifyReference: (path: string, contentHash: string) => Verdict;
}

function absent(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function ownerControlled(stat: BigIntStats) {
  return process.platform === "win32" || !process.getuid ||
    (stat.uid === BigInt(process.getuid()) && (stat.mode & 0o022n) === 0n);
}

function loadProfile(home: string): Profile | "unconfigured" | "unavailable" {
  let descriptor: number | undefined;
  try {
    const root = realpathSync(home);
    const directory = join(root, "perspectives");
    const file = join(directory, "v1.json");
    let dirInfo: BigIntStats;
    let fileInfo: BigIntStats;
    try {
      dirInfo = lstatSync(directory, { bigint: true });
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink() || !ownerControlled(dirInfo) ||
          realpathSync(directory) !== directory) {
        return "unavailable";
      }
      fileInfo = lstatSync(file, { bigint: true });
    } catch (error) {
      if (absent(error)) return "unconfigured";
      return "unavailable";
    }
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || !ownerControlled(fileInfo) ||
        fileInfo.size > BigInt(MAX_FILE_BYTES)) {
      return "unavailable";
    }
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(descriptor, { bigint: true });
    // Tie the opened descriptor to the pre-open identity and recheck the parent
    // before reading. An atomic replacement can be retried on the next request.
    const openedParent = lstatSync(directory, { bigint: true });
    if (!opened.isFile() || !ownerControlled(opened) || opened.size > BigInt(MAX_FILE_BYTES) ||
        !sameFile(fileInfo, opened) || !sameFile(dirInfo, openedParent) || !ownerControlled(openedParent) ||
        realpathSync(directory) !== directory || realpathSync(file) !== file) {
      return "unavailable";
    }
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length <= MAX_FILE_BYTES) {
      const got = readSync(descriptor, buffer, length, buffer.length - length, length);
      if (!got) break;
      length += got;
    }
    const final = fstatSync(descriptor, { bigint: true });
    if (length > MAX_FILE_BYTES || !ownerControlled(final) || opened.size !== final.size ||
        opened.mtimeNs !== final.mtimeNs || opened.ctimeNs !== final.ctimeNs) {
      return "unavailable";
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
    const parsed = profile.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : "unavailable";
  } catch {
    return "unavailable";
  } finally {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* Do not suppress the baseline on a close error. */ }
    }
  }
}

const normalized = (value: string) => value.normalize("NFKC").toLowerCase();
const asciiWord = /[a-z0-9_]/u;

/** Match curated phrases; do not match a shorter Latin term inside another word. */
function matches(query: string, keyword: string) {
  const guardStart = asciiWord.test(keyword[0]);
  const guardEnd = asciiWord.test(keyword.at(-1)!);
  for (let index = query.indexOf(keyword); index !== -1; index = query.indexOf(keyword, index + 1)) {
    const before = index === 0 ? "" : query[index - 1];
    const after = query[index + keyword.length] ?? "";
    if ((!guardStart || !asciiWord.test(before)) && (!guardEnd || !asciiWord.test(after))) return true;
  }
  return false;
}

function inScope(entry: Record, choice: Selection) {
  if (entry.personaId !== choice.personaId) return false;
  if (entry.scope === "portable") return entry.allowedSourceIds.includes(choice.sourceId);
  if (entry.sourceId !== choice.sourceId || (entry.deviceId !== undefined && entry.deviceId !== choice.deviceId)) {
    return false;
  }
  if (choice.engineeringPath === undefined) return entry.engineeringPath === undefined;
  const within = (child: string, parent: string) => child === parent || child.startsWith(parent + "/");
  return within(entry.reference.path, choice.engineeringPath) &&
    (entry.engineeringPath === undefined || within(choice.engineeringPath, entry.engineeringPath));
}

/** Select bounded, verified evidence after project/persona/device/subspace filtering. */
export function selectPerspective(choice: Selection): Result {
  const result: Result = { state: "unavailable", advisory: true, sourceId: choice.sourceId, items: [], withheld: [] };
  if (!source.safeParse(choice.sourceId).success || !id.safeParse(choice.personaId).success ||
      (choice.deviceId !== undefined && !id.safeParse(choice.deviceId).success) ||
      (choice.engineeringPath !== undefined && !relativePath.safeParse(choice.engineeringPath).success) ||
      (choice.query !== undefined && (typeof choice.query !== "string" || choice.query.length > 2048 ||
        /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(choice.query))) ||
      (choice.budget !== undefined && (!Number.isSafeInteger(choice.budget) || choice.budget < 0))) {
    return result;
  }
  const loaded = loadProfile(choice.home);
  if (typeof loaded === "string") return { ...result, state: loaded };
  const selected = loaded.personas.find(entry => entry.id === choice.personaId);
  const availableToProject = loaded.records.some(entry => entry.personaId === choice.personaId &&
    (entry.scope === "project" ? entry.sourceId === choice.sourceId : entry.allowedSourceIds.includes(choice.sourceId)));
  // Do not disclose a profile label just because a caller guessed its ID on an
  // unrelated project. No project binding also means no portable visibility.
  if (!selected || !availableToProject) return { ...result, state: "unknown_persona" };
  result.state = "ready";
  result.persona = selected;
  const query = normalized(choice.query?.trim() ?? "");
  const records = loaded.records.filter(entry => inScope(entry, choice)).map(entry => ({
    entry,
    score: query ? [...new Set(entry.keywords.map(normalized))].filter(term => term && matches(query, term)).length : 0,
  })).filter(({ score }) => !query || score > 0).sort((left, right) =>
    right.score - left.score ||
    Number(right.entry.scope === "project") - Number(left.entry.scope === "project") ||
    (left.entry.id < right.entry.id ? -1 : left.entry.id > right.entry.id ? 1 : 0));
  let remaining = Math.min(choice.budget ?? DEFAULT_BUDGET, MAX_BUDGET);
  const checked = new Map<string, Verdict>();
  for (const { entry } of records) {
    if (remaining === 0 || result.items.length >= MAX_ITEMS) break;
    const cost = entry.summary.length + entry.applicability.length;
    if (cost > remaining) continue;
    const publicFields = { id: entry.id, summary: entry.summary, applicability: entry.applicability,
      ...(entry.recordedAt === undefined ? {} : { recordedAt: entry.recordedAt }) };
    if (entry.scope === "project") {
      const key = entry.reference.path + "\0" + entry.reference.contentHash;
      let state = checked.get(key);
      if (state === undefined) {
        if (checked.size >= MAX_REFERENCE_CHECKS) continue;
        state = "unavailable";
        try {
          const verified = choice.verifyReference(entry.reference.path, entry.reference.contentHash);
          if (verified === "unchanged" || verified === "review") state = verified;
        } catch { /* Treat unreadable or unverified references as unavailable. */ }
        checked.set(key, state);
      }
      if (state !== "unchanged") {
        if (result.withheld.length < MAX_ITEMS) result.withheld.push({ id: entry.id, state });
        continue;
      }
      result.items.push({ ...publicFields, scope: entry.scope, reference: entry.reference });
    } else {
      result.items.push({ ...publicFields, scope: entry.scope, publicationId: entry.publicationId });
    }
    remaining -= cost;
  }
  return result;
}
