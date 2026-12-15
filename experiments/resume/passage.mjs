// Keep BM25's file order and the existing one-line radius / 100 characters per line.
// Prefer windows covering more of the terms that actually contributed to this hit.
export function selectPassage(content, hit) {
  const terms = hit.keywordEvidence?.matchedTerms;
  if (!terms?.length) return null;
  const lines = content.split("\n").map(line => line.trim().slice(0, 100));
  const matches = lines.map(line => {
    const lower = line.toLowerCase();
    return terms.filter(({ term }) => lower.includes(term));
  });

  const score = terms => terms.reduce((sum, term) => sum + term.contribution, 0);
  let best = null;
  for (let i = 0; i < lines.length; i++) {
    if (!matches[i].length) continue;
    const start = Math.max(0, i - 1);
    const end = Math.min(lines.length, i + 2);
    const covered = new Set(matches.slice(start, end).flat());
    const weight = score(terms.filter(term => covered.has(term)));
    const center = score(matches[i]);
    if (!best || weight > best.weight || (weight === best.weight && center > best.center)) {
      best = { start, end, i, weight, center };
    }
  }
  if (!best) return null;
  const { start, end, i } = best;
  return {
    kind: "keyword", matchLine: i + 1, startLine: start + 1, endLine: end,
    excerpt: lines.slice(start, end).map((line, j) => `L${start + j + 1}: ${line}`).join("\n"),
  };
}
