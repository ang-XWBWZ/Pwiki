import {createHash, randomUUID} from "node:crypto";
import {closeSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {normalizeRelPath, type SourceRef} from "@llangtop/pwiki-core";

const limit = 64 * 1024 * 1024;

export async function readAttachment(input: AsyncIterable<Buffer | string>) {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const item of input) {
    const chunk = Buffer.isBuffer(item) ? item : Buffer.from(item);
    bytes += chunk.length;
    if (bytes > limit) throw new Error("Attachment exceeds 64 MiB. No file was written.");
    parts.push(chunk);
  }
  if (!bytes) throw new Error("Attachment is empty. No file was written.");
  return Buffer.concat(parts, bytes);
}

// Local operator only. Explicit destination, no hidden files or directories,
// no replacement. This is a preview binding, not an authentication token.
export function attachment(source: SourceRef, target: string, data: Buffer, approval?: string) {
  const path = normalizeRelPath(target);
  if (!path || path !== target || path.length > 1024 || /[\\:*?"<>|]/.test(path) ||
      path.split("/").some(part => part.startsWith(".") || /[ .]$/.test(part) ||
        /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part)) || /\.md$/i.test(path)) {
    throw new Error("Use an exact repository-relative attachment path; use the Markdown workflow for .md.");
  }
  const root = resolve(source.path);
  let folder = root;
  const check = () => {
    const stat = lstatSync(folder, {throwIfNoEntry:false});
    if (!stat?.isDirectory() || realpathSync(folder) !== folder) throw new Error("Attachment directory must exist inside the repository and must not be a link.");
    return [stat.dev, stat.ino];
  };
  const chain: {directory:string; identity:number[]}[] = [];
  for (const part of ["", ...path.split("/").slice(0,-1)]) {
    folder = join(folder, part);
    chain.push({ directory:folder, identity:check() });
  }
  const dest = join(root,path);
  if (lstatSync(dest,{throwIfNoEntry:false})) throw new Error("Destination exists. Choose a new relative path; the original was not replaced.");
  const contentHash = createHash("sha256").update(data).digest("hex");
  const preview = createHash("sha256").update(JSON.stringify([1,source.id,path,contentHash,...chain.map(x=>x.identity)])).digest("hex");
  const result = {sourceId:source.id, path, bytes:data.length, contentHash, preview};
  if (approval === undefined) return {...result, saved:false};
  if (approval !== preview) throw new Error("Attachment or destination changed. Preview again.");
  const temp = join(dirname(dest),".pwiki-attachment-"+randomUUID()+".tmp");
  let staged = false;
  try {
    const fd = openSync(temp,"wx",0o600);
    staged = true;
    try { writeFileSync(fd,data); fsyncSync(fd); } finally { closeSync(fd); }
    for (const {directory,identity} of chain) {
      folder = directory;
      const now = check();
      if (identity[0] !== now[0] || identity[1] !== now[1]) throw new Error("Attachment directory changed. Nothing published.");
    }
    linkSync(temp,dest);
  } catch {
    throw new Error("Could not save the attachment without overwriting. Check the selected directory.");
  } finally { if (staged) rmSync(temp,{force:true}); }
  return {...result,saved:true};
}
