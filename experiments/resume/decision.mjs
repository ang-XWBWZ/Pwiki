import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";

const digest = text => createHash("sha256").update(text).digest("hex");

// One reviewed decision per Markdown area for this experiment. Store the reference,
// not a second copy of the source. The digest covers the entire reviewed document.
export function decisionNote(decision, hit, passage, reviewedText) {
  const { sourceId, relPath } = hit;
  const { startLine, endLine } = passage;
  return [
    decision, "",
    `> Evidence \`${sourceId}\` \`${relPath}\` L${startLine}-L${endLine}`,
    `> SHA-256 \`${digest(reviewedText)}\``,
  ].join("\n");
}

const reference = /\n\n> Evidence `([a-z0-9_-]+)` `([^`\r\n]+\.md)` L(\d+)-L(\d+)\n> SHA-256 `([a-f0-9]{64})`$/;

export function reopen(engine, areaId, sourceId) {
  const note = engine.readKnowledgeArea(areaId)?.content.trimEnd().replace(/\r\n/g, "\n");
  const match = note?.match(reference);
  if (!match) return { state: "unlinked" };
  const [, id, path, from, to, hash] = match;
  const source = engine.sourceRefs.find(ref => ref.id === sourceId);
  if (!source || id !== sourceId) return { state: "out-of-scope" };
  const citation = { sourceId, path, startLine: Number(from), endLine: Number(to) };
  if (!engine.listFiles(sourceId).some(entry => entry.relPath === path)) {
    return { state: "unavailable", citation };
  }

  // Re-read the actual file. An open engine can still have its pre-edit content cached.
  let text;
  try {
    const root = realpathSync(source.path);
    const file = realpathSync(join(root, path));
    if (relative(root, file).replaceAll("\\", "/") !== path) return { state: "out-of-scope" };
    text = readFileSync(file, "utf8");
  } catch {
    return { state: "unavailable", citation };
  }
  if (digest(text) !== hash) return { state: "review", citation };
  const lines = text.split(/\r?\n/);
  const { startLine, endLine } = citation;
  if (startLine < 1 || endLine < startLine || endLine > lines.length || endLine - startLine > 2) {
    return { state: "unlinked" };
  }
  return {
    state: "unchanged", citation, decision: note.slice(0, match.index),
    evidence: lines.slice(startLine - 1, endLine).join("\n"),
  };
}
