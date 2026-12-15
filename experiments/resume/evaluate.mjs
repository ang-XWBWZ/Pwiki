import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { cases, lookups } from "./cases.mjs";

import { sandbox } from "./sandbox.mjs";

// Mirror the text visible in non-fullContent wiki_search results.
function visible(matches) {
  return matches.map(m => m.kind === "semantic" ? m.excerpt.slice(0, 600) : m.excerpt);
}

// Reproduce the first-token preview at ba9956d on today's ranked files.
function legacyExcerpt(content, tokens) {
  const lines = content.split("\n");
  const i = lines.findIndex(line => tokens.some(token => line.toLowerCase().includes(token)));
  if (i < 0) return "";
  const start = Math.max(0, i - 1);
  return lines.slice(start, i + 2).map((line, j) => `L${start + j + 1}: ${line.trim().slice(0, 100)}`).join("\n");
}

async function compare(engine, source, query, mode) {
  const { tokenize } = await import("../../core/dist/index.js");
  const tokens = tokenize(query);
  const hits = await engine.search(query, mode, { source: source.id });
  if (mode === "hybrid") {
    assert(hits.some(h => h.semanticScore !== undefined), "No semantic candidates for " + query);
  }
  return hits.slice(0, 3).map(hit => {
    assert.equal(hit.sourceId, source.id);
    const entry = engine.readEntry(hit.relPath, hit.sourceId);
    const after = hit.matches ?? [];
    const before = after.filter(m => m.kind !== "keyword");
    if (hit.keywordEvidence) before.push({ kind: "keyword", excerpt: legacyExcerpt(entry.content, tokens) });
    return { path: hit.relPath, legacy: visible(before), current: visible(after) };
  });
}

async function evaluate(engine, source, mode, name, rows) {
  let files = 0, legacy = 0, current = 0;
  let oldLength = 0, newLength = 0;
  console.log(`\n${mode} · ${name} · file rank / legacy / current`);
  for (const [query, path, marker] of rows) {
    const reference = engine.readEntry(path, source.id);
    assert(reference?.content.includes(marker), `Reference changed in ${path} for ${query}`);
    const results = await compare(engine, source, query, mode);
    for (const result of results) {
      oldLength += result.legacy.join("").length;
      newLength += result.current.join("").length;
    }
    const rank = results.findIndex(r => r.path === path);
    const oldHit = results[rank]?.legacy.some(text => text.includes(marker)) ?? false;
    const newHit = results[rank]?.current.some(text => text.includes(marker)) ?? false;
    files += Number(rank >= 0);
    legacy += Number(oldHit);
    current += Number(newHit);
    console.log(rank + 1 || "-", oldHit ? "✓" : "·", newHit ? "✓" : "·", query);
  }
  console.log(`Out of ${rows.length} — file in top 3: ${files}, legacy: ${legacy}, current: ${current}`);
  console.log("Mean excerpt length per query (UTF-16 units)", Math.round(oldLength / rows.length), "→", Math.round(newLength / rows.length));
}

const original = process.argv.includes("--original");
const models = process.argv.slice(2).find(arg => arg !== "--original");
console.log("Documents", original ? "ba9956d" : "working tree");
if (models && !statSync(models).isDirectory()) throw new Error("Expected a local model directory");
await sandbox(async (engine, source, analyzer) => {
  console.log("Segmenter", analyzer);
  for (const mode of models ? ["keyword", "hybrid"] : ["keyword"]) {
    await evaluate(engine, source, mode, "questions", cases);
    await evaluate(engine, source, mode, "identifiers", lookups);
  }
}, models, original);
