// In-memory contract model, not a persistence format or a network protocol.
import { createHash } from "node:crypto";
const hash = s => createHash("sha256").update(s, "utf8").digest("hex");
const sorted = xs => [...new Set(xs)].sort();
const equals = (xs, ys) => JSON.stringify(xs) === JSON.stringify(ys);

export function revision({ project, document, origin, path, body, parents = [] }) {
  if (![project, document, origin, path].every(x => typeof x === "string" && x.length) ||
      (body !== null && typeof body !== "string") || !Array.isArray(parents) ||
      parents.some(p => typeof p !== "string" || !/^[0-9a-f]{64}$/.test(p))) throw Error("Invalid revision");
  const inputs = [project, document, origin, path, body, sorted(parents)];
  return Object.freeze({ project, document, origin, path, body, parents: Object.freeze(inputs[5]),
    id: hash(JSON.stringify(inputs)), blob: body === null ? null : hash(body) });
}

export class Replica {
  #versions = new Map(); #heads = new Set(); #quarantine = new Map(); #root;
  constructor(root) {
    if (root.parents.length) throw Error("Expected genesis");
    this.#root = root.id;
    if (this.receive(root) !== "admitted") throw Error("Invalid genesis");
  }
  get heads() { return sorted(this.#heads); }
  receive(obj) {
    const v = revision(obj); // do not retain caller-owned mutable objects
    if (v.id !== obj.id || v.blob !== obj.blob) throw Error("Digest mismatch");
    if (this.#versions.has(v.id)) return "duplicate";
    const base = this.#versions.get(this.#root);
    if ((v.parents.length === 0 && v.id !== this.#root) ||
        (base && (v.project !== base.project || v.document !== base.document || v.origin !== base.origin)) ||
        v.parents.some(p => this.#quarantine.has(p))) {
      this.#quarantine.set(v.id, v); return "quarantined";
    }
    if (v.parents.some(p => !this.#versions.has(p))) return "missing_parents";
    this.#versions.set(v.id, v);
    for (const parent of v.parents) this.#heads.delete(parent);
    this.#heads.add(v.id);
    return "admitted";
  }
  current() {
    if (this.#heads.size !== 1) return { state: "conflict", heads: this.heads };
    const v = this.#versions.get(this.heads[0]);
    return v.body === null ? { state: "deleted" } : { state: "current", revision: v };
  }
  write(expectedHeads, path, body) {
    if (!equals(this.heads, sorted(expectedHeads))) throw Error("HEAD_SET_CHANGED");
    const v = revision({ ...this.#versions.get(this.#root), parents: this.heads, path, body });
    this.receive(v); return v;
  }
  cite(id, first, last) {
    const v = this.#versions.get(id);
    if (!v || v.body === null) throw Error("Historical content unavailable");
    const lines = v.body.split(/\r?\n/);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > lines.length)
      throw Error("Invalid line range");
    return Object.freeze({ project: v.project, document: v.document, revision: v.id, blob: v.blob, first, last,
      excerpt: lines.slice(first - 1, last).join("\n") });
  }
  evidence(ref) {
    const exact = this.cite(ref.revision, ref.first, ref.last);
    if (!["project", "document", "blob", "excerpt"].every(k => ref[k] === exact[k])) throw Error("Citation mismatch");
    const current = this.current();
    if (current.state !== "current") return { original: exact, location: current.state };
    const next = current.revision;
    if (next.id === ref.revision) return { original: exact, location: "original" };
    const lines = next.body.split(/\r?\n/); const size = ref.last - ref.first + 1; const matches = [];
    for (let i = 0; i + size <= lines.length; i++)
      if (lines.slice(i, i + size).join("\n") === exact.excerpt) matches.push(i + 1);
    if (matches.length !== 1) return { original: exact, location: matches.length ? "ambiguous" : "missing" };
    return { original: exact, location: "candidate", candidate: this.cite(next.id, matches[0], matches[0] + size - 1) };
  }
}
