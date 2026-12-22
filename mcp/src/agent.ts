import { isAbsolute, resolve } from "node:path";
import { statSync } from "node:fs";
import type { ProjectContext, WikiEngine, WikiStatus } from "@llangtop/pwiki-core";

export function contextNext(context: ProjectContext) {
  const cp = context.checkpoint;
  if (cp) {
    if (cp.status === "retracted") return "This snapshot was withdrawn. Do not resume it.";
    if (cp.state === "review" || cp.state === "unavailable") return "Old progress withheld. Recheck the original files before continuing.";
    if (context.truncated) return "Some fields omitted. Increase budget before continuing.";
    return "Check task status and references. Session-only claims are not file-verified. Use wiki_minutes for history.";
  }
  if (context.tasks?.length) {
    return "Check nextTaskOffset for more candidates. Match by intent, ask if ambiguous, then call wiki_context with taskId. Use projectOnly=true for decisions.";
  }
  if (context.refresh.length) return "Refresh this source with wiki_refresh before relying on the affected files.";
  if (!context.files) return "Check the selected directory or pathPrefix and refresh after adding Markdown.";
  if (context.mode === "overview") return "Use wiki_context with a question, or wiki_read_entry on a suggested file.";
  return context.passages.length ? "Cite the relevant passages. Use wiki_read_entry for the full source."
    : "No verified passage found. Try fewer terms or call wiki_status with checkChanges=true.";
}

export function response(value: Record<string, unknown>, display = JSON.stringify(value)) {
  return { content: [{ type: "text" as const, text: display }], structuredContent: value };
}

export function failure(code: string, message: string, next = "Call wiki_status to check available sources.") {
  return { ...response({ code, message, next }), isError: true };
}

/** WIKI_SOURCE is an explicit opt-in. A plain connection never guesses a directory. */
export async function prepareSource(engine: WikiEngine, path?: string) {
  if (!path) return;
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Set WIKI_SOURCE to an existing absolute Markdown directory and restart the server.");
  }
  const absolute = resolve(path);
  const existing = engine.sourceRefs.find(s => s.path === absolute);
  if (!existing && !engine.addSource(absolute)) throw new Error("Could not register WIKI_SOURCE.");
  const { sourceId, added, modified, removed, unchanged, index } =
    await engine.refreshSource(absolute, { keywordOnly: true });
  return { sourceId, added, modified, removed, unchanged, index };
}

export function readiness(status: WikiStatus, selected?: string, setupError?: string) {
  const { sourceStates: sources, files, semantic, model, embeddings, backgroundVectors, reranker, compiled, lastScan, sourcePathHint } = status;
  const source = selected ? sources.find(s => s.id === selected) :
    sources.length === 1 ? sources[0] : undefined;
  const overview = {
    sources, files, semantic, model, embeddings, compiled, lastScan, backgroundVectors, sourcePathHint,
    reranker: { enabled: reranker.enabled, loaded: reranker.loaded, lastError: reranker.lastError },
    sourceId: source?.id,
  };
  if (setupError) return { ...overview, state: "setup_error", next: setupError };
  if (!sources.length) return { ...overview, state: "empty",
    next: "Have the local operator register this repository with pwiki load <directory>. Keyword search needs no download or API key." };
  if (!source) return { ...overview, state: "choose_source",
    next: "Select a repository source ID. Use wiki_status(discoverProjects=true) for declared project entries or wiki_context for explicit source lookup." };
  if (!source.available) return { ...overview, state: "unavailable",
    next: "Reconnect the source directory before calling wiki_refresh. Its index has been preserved." };
  if (!source.indexed || !source.files) return { ...overview, state: source.indexed ? "empty_source" : "needs_refresh",
    next: "Check that the source contains .md files, then call wiki_refresh for this source ID." };
  if (source.hashedFiles < source.files) return { ...overview, state: "needs_refresh",
    next: "Call wiki_refresh for this source ID to add missing document hashes before requesting citations." };
  const state = !semantic ? "keyword" : source.embeddedFiles === source.files ? "hybrid" : "partial";
  return {
    ...overview, state,
    next: "Call wiki_context for evidence or task candidates. For a declared project entry, use wiki_status(discoverProjects=true).",
    ...(source.needsRefresh ? { maintenance: "Call wiki_refresh for this source to update incomplete indexes." } : {}),
    ...(!semantic ? { optional: "For semantic retrieval, call wiki_enable_semantic with enabled=true, then wiki_refresh." } : {}),
  };
}
