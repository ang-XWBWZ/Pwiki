#!/usr/bin/env node
// cli/src/index.ts — Wiki CLI (v1.0)

import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { Command } from "commander";
import {
  WikiEngine,
  migrateMilestoneLedger,
  verifySearchPage,
  setRerankerConfig, normalizeRelPath,
} from "@llangtop/pwiki-core";
import type { EmbeddingDtype, EmbeddingPooling, RerankerConfig, SearchMode } from "@llangtop/pwiki-core";
import { attachment, readAttachment } from "./attachment.js";
import { installClientConfig, verifyLocalConnection } from "./onboarding.js";

// Console encoding fix for Windows
if (process.platform === "win32") {
  try { execSync("chcp 65001 > nul", { stdio: "pipe", timeout: 2000 }); } catch {}
}

function readVersion(): string {
  try {
    const __dirname = dirname(fileURLToPath(import.meta.url));
    return JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf-8")).version || "1.0.0";
  } catch { return "1.0.0"; }
}

function defaultDir(): string {
  return process.env.WIKI_HOME || join(process.env.HOME || process.env.USERPROFILE || ".", ".pwiki");
}

const program = new Command();
program
  .name("pwiki")
  .description("Wiki knowledge base — search, manage, and query your local knowledge")
  .version(readVersion())
  .option("-d, --dir <path>", "Wiki data directory", defaultDir());

let _engine: WikiEngine | null = null;

function engine(): WikiEngine {
  if (!_engine) {
    const opts = program.opts();
    _engine = new WikiEngine({ basePath: opts.dir, modelId: process.env.WIKI_MODEL_ID || undefined });
  }
  return _engine;
}

function loadedSource(selector: string) {
  const value = selector.trim();
  if (!value) return null;
  const refs = engine().sourceRefs;
  const direct = refs.find((ref) => ref.id === value);
  if (direct) return direct;
  const byName = refs.filter((ref) => ref.name === value);
  return byName.length === 1 ? byName[0] : null;
}

function selectedId(value?: string) {
  if (!value) return engine().sourceRefs.find(ref => ref.path === process.env.WIKI_SOURCE)?.id;
  const source = loadedSource(value);
  if (!source) throw new Error("Select a loaded source ID or unique name, not a filesystem path.");
  return source.id;
}

program.command("source-path <source-id>")
  .description("Explicit local administrator lookup; not a repository operation input")
  .action((id) => {
    const source = engine().sourceRefs.find(ref => ref.id === id);
    if (!source) { console.error("Use an exact source ID from pwiki status."); process.exitCode = 1; return; }
    console.log(source.path);
  });

program.command("attach <relative-path>")
  .description("Preview a new attachment from stdin, then apply the exact approved preview")
  .requiredOption("--source <source-id>", "Loaded repository source ID")
  .option("--apply <preview>", "Apply the reviewed preview using the same input bytes")
  .action(async (path, opts) => {
    try {
      const source = engine().sourceRefs.find(ref => ref.id === opts.source);
      if (!source) throw new Error("Use the exact source ID.");
      if (process.stdin.isTTY) throw new Error("Pass the attachment bytes through stdin.");
      console.log(JSON.stringify(attachment(source,path,await readAttachment(process.stdin),opts.apply),null,2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Attachment operation failed.");
      process.exitCode = 1;
    }
  });

program
  .command("connect [directory]")
  .description("Print local MCP configuration; opt in to checking or writing it")
  .option("--check", "Launch the generated MCP configuration and check project status")
  .option("--query <text>", "Verify an actual keyword citation via MCP (implies --check)")
  .option("--write <file>", "Add the generated entry to this explicit JSON client config")
  .action(async (directory: string | undefined, options: { check?: boolean; query?: string; write?: string }) => {
    const source = directory ?? process.env.WIKI_SOURCE;
    if (source && !statSync(resolve(source), { throwIfNoEntry: false })?.isDirectory()) {
      console.error("Choose an existing Markdown directory.");
      process.exitCode = 1;
      return;
    }
    // Use the actual executable and installed server so desktop clients need no shell PATH setup.
    const find = createRequire(import.meta.url);
    let server: string;
    try {
      server = find.resolve("@llangtop/pwiki-mcp");
      if (!existsSync(server) || !statSync(server).isFile() || !server.endsWith(".js")) throw new Error();
    } catch {
      console.error("Install @llangtop/pwiki-mcp alongside the CLI, or build the MCP workspace first.");
      process.exitCode = 1;
      return;
    }
    const env = {
      WIKI_HOME: resolve(program.opts().dir),
      ...(source ? { WIKI_SOURCE: resolve(source) } : {}),
      ...(process.env.WIKI_MODELS_DIR ? { WIKI_MODELS_DIR: resolve(process.env.WIKI_MODELS_DIR) } : {}),
      ...(process.env.WIKI_MODEL_ID ? { WIKI_MODEL_ID: process.env.WIKI_MODEL_ID } : {}),
    };
    const launch = { command: process.execPath, args: [server], env };
    console.log(JSON.stringify({ mcpServers: { pwiki: launch } }, null, 2));
    if (options.query !== undefined && (!source || !options.query.trim())) {
      throw new Error("Choose a Markdown directory and a non-empty query to verify a citation.");
    }
    if (options.check || options.query !== undefined) {
      const result = await verifyLocalConnection(launch, options.query?.trim());
      console.error(`MCP check passed: ${result.files} indexed Markdown file(s).`);
      if (result.citation) {
        const c = result.citation;
        console.error(`Verified citation: ${JSON.stringify(c.path)}#L${c.startLine}-L${c.endLine} (${c.contentHash})`);
      }
    }
    if (options.write) {
      const result = installClientConfig(options.write, launch);
      console.error(result.changed ? `Wrote ${result.file}. Reconnect your client to load Pwiki.` : `Pwiki already configured in ${result.file}.`);
      if (result.backup) console.error(`Backup: ${result.backup}`);
    }
  });
program
  .command("start <directory>")
  .description("Index a Markdown project and show your first cited keyword result without a model")
  .requiredOption("--query <text>", "A word or phrase found in your Markdown")
  .action(async (directory: string, options: { query: string }) => {
    const path = resolve(directory);
    const query = options.query.trim();
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Choose an existing Markdown directory.");
    if (!query) throw new Error("Give a non-empty keyword from your Markdown.");
    const wiki = engine();
    wiki.addSource(path);
    const files = await wiki.loadSource(path, { keywordOnly: true });
    if (!files) throw new Error("No Markdown files found. Choose a directory containing .md files.");
    const result = await wiki.context({ source: path, query, mode: "keyword", limit: 3 });
    if (!result.passages.length) throw new Error("Indexed Markdown, but no current citation matched. Try a keyword from your files.");
    console.log(`Indexed ${files} Markdown file(s) in ${JSON.stringify(path)}.`);
    for (const p of result.passages) {
      const c = p.citation;
      console.log(`\n${c.path}#L${c.startLine}-L${c.endLine}\n${p.text}${p.truncated ? "…" : ""}`);
    }
    console.log("\nTo use this project in an Agent: pwiki connect <directory> --query <text>");
  });

// ═══════════════ search ═══════════════

program
  .command("context [query]")
  .alias("resume")
  .description("Resume one project or retrieve current passages with citations")
  .option("--source <source>", "Source ID, unique name")
  .option("--task <id>", "Resume a task from the project overview")
  .option("--task-offset <n>", "Continue a task list at nextTaskOffset")
  .option("--include-closed", "Also list completed, cancelled and retracted tasks")
  .option("--project-only", "Skip tasks and show project decisions and entry points")
  .option("--path-prefix <path>", "Only this directory or file within the source")
  .option("--budget <n>", "Maximum excerpt and decision characters", "3000")
  .option("--limit <n>", "Maximum passages and decisions", "5")
  .option("-k, --keyword", "Keyword only")
  .option("-s, --semantic", "Semantic only")
  .option("--json", "Return machine-readable context and document hashes")
  .action(async (query, opts) => {
    try {
      const wiki = engine();
      if (opts.semantic && query && !wiki.semanticEnabled) throw new Error("Semantic search is off. Use -k or run pwiki setup and pwiki refresh.");
      const result = await wiki.context({
        taskId: opts.task, taskOffset: opts.taskOffset === undefined ? undefined : Number(opts.taskOffset),
        includeClosed: opts.includeClosed, projectOnly: opts.projectOnly,
        source: selectedId(opts.source), pathPrefix: opts.pathPrefix,
        budget: Number(opts.budget), limit: Number(opts.limit), query,
        mode: opts.keyword ? "keyword" : opts.semantic ? "semantic" : "hybrid",
      });
      if (opts.json) return console.log(JSON.stringify(result, null, 2));
      const mode = result.mode === "hybrid" && !wiki.semanticEnabled ? "keyword only" : result.mode;
      console.log(`${result.name}  ·  ${result.files} files  ·  ${mode}\nSource  ${result.sourceId}`);
      for (const task of result.tasks ?? []) {
        console.log(`  ${task.taskId}  ·  ${task.title}  [${task.status}]`);
      }
      if (result.tasks?.length) console.log("Select a task with --task <id> or show decisions with --project-only.");
      if (result.nextTaskOffset !== undefined) console.log("More tasks: --task-offset " + result.nextTaskOffset);
      const cp = result.checkpoint;
      if (cp) {
        console.log(`\n${cp.title}  ·  ${cp.status}  ·  ${cp.state}  ·  ${cp.author}  ·  ${cp.createdAt}`);
        for (const ref of cp.references) console.log(`  ${ref.path}  [${ref.state}]`);
        if (cp.state === "review" || cp.state === "unavailable") console.log("Progress withheld. Review the original files.");
        if (cp.state === "unverified") console.log("No verified file version. Check session claims before use.");
        if (cp.verified) console.log("Reported results: " + cp.verified);
        if (cp.unverified) console.log("To verify: " + cp.unverified);
        if (cp.pendingDecision) console.log("Awaiting decision: " + cp.pendingDecision);
        if (cp.next) console.log("Next: " + cp.next);
      }
      for (const d of result.decisions) {
        const label = d.state === "unchanged" ? "Source unchanged" : d.state === "review" ? "Review required" : "Source unavailable";
        console.log(`\n${label}  ·  ${d.key}  ·  ${d.citation.path}#L${d.citation.startLine}-L${d.citation.endLine}`);
        if (d.decision) console.log(d.decision);
      }
      if (result.suggestedFiles.length) console.log("\nStart here\n" + result.suggestedFiles.join("\n"));
      for (const p of result.passages) {
        const c = p.citation;
        console.log(`\n${c.path}#L${c.startLine}-L${c.endLine}  ·  ${p.kind}\n${p.text}${p.truncated ? "…" : ""}`);
      }
      if (result.refresh.length) console.log(`\nSource changed or unavailable. Check the files and run pwiki refresh ${result.sourceId}.\n${result.refresh.join("\n")}`);
      if (!result.files) console.log("\nNo indexed Markdown here. Check the path and run pwiki refresh.");
      else if (query && !result.passages.length) console.log("\nNo verified passage found. Try fewer terms or check the source.");
      if (result.truncated) console.log("\nSome context was omitted. Adjust --limit or --budget to read more.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const next = "Run pwiki status to check sources.";
      if (opts.json) console.log(JSON.stringify({ error: message, next }));
      else console.error(message, next);
      process.exitCode = 1;
    }
  });

program
  .command("remember <key> <decision>")
  .description("Save a cited receipt in the selected repository; keep the full decision in repository Markdown")
  .requiredOption("--source <id>", "Source ID in the citation")
  .requiredOption("--path <path>", "Source-relative Markdown path")
  .requiredOption("--lines <start-end>", "Reviewed line range, e.g. 12-14")
  .requiredOption("--hash <sha256>", "contentHash from the reviewed citation")
  .option("--previous-revision <sha256>", "Revision of a decision you intend to replace")
  .action((key, decision, opts) => {
    try {
      const lines = /^(\d+)-(\d+)$/.exec(opts.lines);
      if (!lines) throw new Error("Use --lines START-END.");
      const result = engine().remember({ key, decision, previousRevision: opts.previousRevision,
        citation: { sourceId: opts.source, path: opts.path, contentHash: opts.hash,
          startLine: Number(lines[1]), endLine: Number(lines[2]) },
      });
      console.log(`${result.saved ? "Saved" : "Already saved"}  ${result.path}\nVerify  pwiki resume --source ${opts.source}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  });

program
  .command("search <query>")
  .description("Search the wiki")
  .option("-k, --keyword", "Keyword only")
  .option("-s, --semantic", "Semantic only")
  .option("--source <source>", "Source ID, unique name")
  .option("--path-prefix <path>", "Source-relative directory or file (requires --source)")
  .option("-p, --page <n>", "Page number", "1")
  .option("-f, --full", "Full content (5 per page)")
  .action(async (query: string, opts: any) => {
    let mode: SearchMode = "hybrid";
    if (opts.keyword) mode = "keyword";
    else if (opts.semantic) mode = "semantic";

    let hits;
    try {
      hits = await engine().search(query, mode, {
        source: selectedId(opts.source),
        pathPrefix: opts.pathPrefix,
      });
    } catch (error: any) {
      console.error(`Search failed: ${error?.message ?? String(error)}`);
      process.exitCode = 1;
      return;
    }
    if (!hits.length) { console.log(`No results for "${query}" (${mode})`); return; }

    const limit = opts.full ? 5 : 10;
    const page = Math.max(1, parseInt(opts.page) || 1);
    const { current: pageHits, refresh } = verifySearchPage(hits.slice((page - 1) * limit, page * limit));

    console.log(`"${query}" — ${hits.length} results (${mode})${hits.length > limit ? ` page ${page}` : ""}`);
    console.log("─".repeat(60));
    if (refresh.length) {
      for (const id of new Set(refresh.map(item => item.sourceId))) {
        console.log(`Outdated excerpts withheld. Check the source and run pwiki refresh ${id}.`);
      }
    }

    for (let i = 0; i < pageHits.length; i++) {
      const h = pageHits[i];
      const tags = h.tags.length ? ` [${h.tags.join(", ")}]` : "";
      console.log(`${i + 1}. ${h.title}${tags}`);
      console.log(`   ${h.relPath}${h.sourceId ? ` [source: ${h.sourceId}]` : ""}`);
      if (h.snippet) {
        for (const line of h.snippet.split("\n").slice(0, 3)) {
          if (line.trim()) console.log(`   ${line}`);
        }
      }
      console.log();
    }
  });

// ═══════════════ load / unload / refresh ═══════════════

program
  .command("load <path>")
  .description("Load a directory as wiki data source")
  .action(async (path: string) => {
    const abs = resolve(path);
    try {
      if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        console.error(`Invalid source directory: ${abs}`);
        process.exitCode = 1;
        return;
      }
    } catch {
      console.error(`Invalid source directory: ${abs}`);
      process.exitCode = 1;
      return;
    }
    if (!engine().addSource(abs)) { console.log(`Already loaded: ${abs}`); return; }
    const count = await engine().loadSource(abs, { keywordOnly: true });
    const id = engine().sourceRefs.find(ref => ref.path === abs)?.id;
    console.log(`Loaded ${count} .md files from ${abs}`);
    if (count) console.log(`Try  pwiki context "your question" --source ${id} -k`);
    console.log(`For semantic and hybrid retrieval, enable semantic search and run pwiki refresh ${id}.`);
  });

program
  .command("unload [source-id]")
  .description("Remove a loaded source registration by ID (omit to list)")
  .action((id?: string) => {
    const refs = engine().sourceRefs;
    if (!id) { for (const ref of refs) console.log(ref.id); return; }
    const selected = refs.find(s => s.id === id);
    if (!selected) { console.error("Use the exact source ID."); process.exitCode = 1; return; }
    const removed = engine().removeSource(selected.id);
    console.log(removed ? `Removed: ${selected.id}` : "Source not found");
  });

program
  .command("refresh [source]")
  .description("Update changed Markdown and missing embeddings by source ID, unique name")
  .option("--full", "Rebuild all keyword postings, including unchanged documents")
  .action(async (source, opts) => {
    source ??= selectedId();
    if (source) {
      const resolved = loadedSource(source);
      if (!resolved) {
        console.error(`Source not found or ambiguous: ${source}`);
        process.exitCode = 1;
        return;
      }
      const result = await engine().refreshSource(resolved.id, { full: opts.full });
      console.log(`${resolved.name}  ·  ${result.files} files  ·  index ${result.index}`);
      console.log(`${result.added} added, ${result.modified} modified, ${result.removed} removed, ${result.unchanged} unchanged`);
      if (result.generatedChunks) console.log(`${result.generatedChunks} new embeddings`);
    } else {
      const r = await engine().load({ full: opts.full });
      console.log(`Refreshed all: ${r.files} files from ${r.sources} sources`);
    }
  });

// ═══════════════ read / create ═══════════════

program
  .command("read <path>")
  .description("Read a wiki entry's full content")
  .option("--source <source>", "Source ID, unique name")
  .action((path: string, opts: any) => {
    let result;
    try {
      if (!normalizeRelPath(path)) throw new Error("Select a repository-relative file.");
      result = engine().readEntry(path, selectedId(opts.source));
    } catch (error) { console.error((error as Error).message); process.exitCode = 1; return; }
    if (!result) { console.error("Repository entry not found."); process.exitCode = 1; return; }
    console.log(`# ${result.entry.title}\n`);
    console.log(result.content);
  });

program
  .command("create <source> <path>")
  .description("Create a new wiki entry")
  .option("-t, --title <title>", "Document title")
  .option("--tags <tags>", "Comma-separated tags")
  .option("--content <text>", "Body content")
  .action(async (source: string, path: string, opts: any) => {
    const tags = opts.tags ? opts.tags.split(",").map((t: string) => t.trim()) : [];
    const resolved = loadedSource(source);
    if (!resolved) {
      console.error(`Source not found or ambiguous: ${source}`);
      process.exitCode = 1;
      return;
    }
    const result = await engine().createEntry(resolved.path, path, opts.title, tags, opts.content ?? "");
    if (result.startsWith("exists")) console.log(result);
    else if (result.startsWith("source-not-found:") || result.startsWith("invalid-path:") || result.startsWith("write-failed:")) {
      console.error(result);
      process.exitCode = 1;
    } else console.log(`Created: ${result}`);
  });

// ═══════════════ knowledge areas ═══════════════

const areaCommand = program
  .command("area")
  .description("Manage dedicated domain knowledge Markdown files (not indexed as sources)");

areaCommand
  .command("list")
  .description("List dedicated domain knowledge files")
  .action(() => {
    const areas = engine().listKnowledgeAreas();
    if (areas.length === 0) {
      console.log("No knowledge areas.");
      return;
    }
    for (const area of areas) {
      console.log(`${area.id}  ${area.relPath}  ${area.bytes} bytes  ${area.updatedAt}`);
    }
  });

areaCommand
  .command("read <areaId>")
  .description("Read one dedicated domain knowledge file")
  .action((areaId: string) => {
    try {
      const area = engine().readKnowledgeArea(areaId);
      if (!area) {
        console.error(`Knowledge area not found: ${areaId}`);
        process.exitCode = 1;
        return;
      }
      console.log(area.content);
    } catch (error) {
      console.error(`Knowledge area read failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });

if (process.env.PWIKI_ENABLE_LEGACY_AREA_WRITE === "1") areaCommand
  .command("write <areaId>")
  .description("Legacy local area write; not a repository deliverable")
  .option("--content <text>", "Complete Markdown content")
  .option("--file <path>", "Read complete Markdown content from a UTF-8 file")
  .action((areaId: string, opts: any) => {
    if (opts.content !== undefined && opts.file !== undefined) {
      console.error("Use either --content or --file, not both.");
      process.exitCode = 1;
      return;
    }
    if (opts.content === undefined && opts.file === undefined) {
      console.error("Provide --content or --file.");
      process.exitCode = 1;
      return;
    }

    let content = opts.content as string | undefined;
    if (opts.file !== undefined) {
      try {
        content = readFileSync(resolve(opts.file), "utf-8");
      } catch (error) {
        console.error(`Knowledge area input could not be read: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
        return;
      }
    }

    try {
      const area = engine().writeKnowledgeArea(areaId, content ?? "");
      console.log(`Written: ${area.id} (${area.bytes} bytes, ${area.contentHash})`);
    } catch (error) {
      console.error(`Knowledge area write failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });

program.command("milestone-migrate")
  .description("Preview legacy milestones that would be copied into the selected repository")
  .requiredOption("--source <id>", "Exact loaded source ID")
  .option("--apply", "Copy to the repository after reviewing its audience and stopping older writers")
  .action((opts) => {
    try { console.log(JSON.stringify(migrateMilestoneLedger(engine(), opts.source, Boolean(opts.apply)), null, 2)); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
  });

// ═══════════════ status ═══════════════

program
  .command("status")
  .alias("info")
  .description("Show wiki status")
  .option("--json", "Return structured status and per-source coverage")
  .option("--check [source]", "Read-only comparison with disk for one source ID or unique name")
  .action(async (opts) => {
    const s = engine().status();
    let changes;
    try { changes = opts.check ? await engine().checkChanges(selectedId(opts.check === true ? undefined : opts.check)) : undefined; }
    catch (error) { console.error((error as Error).message); process.exitCode = 1; return; }
    if (opts.json) return console.log(JSON.stringify({ ...s, changes }, null, 2));
    if (changes) {
      console.log(`${changes.sourceId}  ·  ${changes.added} added, ${changes.modified} modified, ${changes.removed} removed`);
      for (const item of changes.changes) console.log(`  ${item.kind.padEnd(9)} ${item.path}`);
      if (changes.omitted) console.log(`  … ${changes.omitted} more changes`);
      if (changes.changes.length) console.log(`  Apply with pwiki refresh ${changes.sourceId}\n`);
    }
    console.log(s.sourcePathHint);
    console.log(`Sources:    ${s.sources.length}`);
    console.log(`Files:      ${s.files}`);
    console.log(`Semantic:   ${s.semantic ? "ON" : "OFF"}`);
    console.log(`Reranker:   ${s.reranker.enabled ? `ON (${s.reranker.model}, ${s.reranker.dtype}${s.reranker.loaded ? ", loaded" : ""})` : "OFF"}`);
    console.log(`Embeddings: ${s.embeddings}`);
    console.log(`Centroid:   ${s.centroid ? "yes" : "no"}`);
    console.log(`Compiled:   ${s.compiled}`);
    console.log(`Model:      ${s.model} (${s.modelDim}d)`);
    console.log(`Last scan:  ${s.lastScan || "never"}`);
    if (s.sources.length) {
      console.log("\nSource shards:");
      s.sourceStates.forEach((source, i) => {
        console.log(`  ${i + 1}. ${source.id}  ${source.name}  ·  ${source.files} files  ·  ${source.embeddedFiles} embedded`);
        console.log(!source.available ? "     Reconnect this directory before refreshing." :
          !source.files || source.needsRefresh ? `     pwiki refresh ${source.id}` : `     pwiki resume --source ${source.id}`);
      });
    } else console.log("\nStart with  pwiki load <directory>  for immediate keyword search.");
  });

// ═══════════════ semantic ═══════════════

program
  .command("semantic <state>")
  .description("Enable/disable semantic search")
  .option("--use-model <id>", "Switch embedding model")
  .action(async (state: string, opts: any) => {
    if (state === "off") {
      engine().disableSemantic();
      console.log("Semantic search OFF.");
      return;
    }
    const result = await engine().enableSemantic(opts.useModel);
    if (!result.ok) {
      console.log("FAIL " + result.msg);
      console.log("\nModel needs to be downloaded:");
      console.log(`  pwiki model-download -m ${opts.useModel || "bge-base-zh-v1.5"}`);
      return;
    }
    console.log("OK " + result.msg);
  });

program
  .command("reranker <state>")
  .description("Enable/disable optional Cross-Encoder reranking for hybrid search")
  .option("-m, --model <id>", "Cross-Encoder model identifier")
  .option("--dtype <dtype>", "Model dtype: int8, fp16, or fp32")
  .option("--input-top-k <n>", "Candidates sent to the reranker")
  .option("--output-top-k <n>", "Final results retained after reranking")
  .option("--max-length <n>", "Maximum paired token length")
  .option("--batch-size <n>", "Paired inputs per inference batch")
  .action((state: string, opts: any) => {
    if (state !== "on" && state !== "off") {
      console.error("State must be 'on' or 'off'.");
      process.exitCode = 1;
      return;
    }

    const parsePositiveInt = (name: string, value: unknown): number | undefined => {
      if (value === undefined) return undefined;
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`${name} must be a positive integer`);
      }
      return parsed;
    };

    try {
      // 先初始化 Engine，确保 --dir 与其它 CLI 子命令使用同一 config.json。
      engine();
      const patch: Partial<RerankerConfig> = { enabled: state === "on" };
      if (opts.model !== undefined) patch.model = opts.model;
      if (opts.dtype !== undefined) patch.dtype = opts.dtype;
      const inputTopK = parsePositiveInt("--input-top-k", opts.inputTopK);
      const outputTopK = parsePositiveInt("--output-top-k", opts.outputTopK);
      const maxLength = parsePositiveInt("--max-length", opts.maxLength);
      const batchSize = parsePositiveInt("--batch-size", opts.batchSize);
      if (inputTopK !== undefined) patch.inputTopK = inputTopK;
      if (outputTopK !== undefined) patch.outputTopK = outputTopK;
      if (maxLength !== undefined) patch.maxLength = maxLength;
      if (batchSize !== undefined) patch.batchSize = batchSize;
      const config = setRerankerConfig(patch);
      console.log(`Reranker ${config.enabled ? "ON" : "OFF"}: ${config.model} (${config.dtype})`);
      if (config.enabled) {
        console.log("The model is lazy-loaded on the first hybrid search.");
      }
    } catch (error) {
      console.error(`Reranker configuration failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });

program
  .command("embed [source]")
  .description("Generate embeddings for indexed files")
  .action(async (source?: string) => {
    try {
      const r = await engine().generateEmbeddings(source);
      console.log(`Embedded: ${r.embedded} files`);
    } catch (e: any) {
      console.log(`Error: ${e.message}`);
    }
  });

// ═══════════════ compile ═══════════════

program
  .command("compile-status")
  .description("Show LLM compilation status")
  .action(() => {
    const s = engine().compileStatus();
    console.log(`Total:     ${s.total}`);
    console.log(`Compiled:  ${s.compiled}`);
    console.log(`Remaining: ${s.uncompiled.length}`);
    if (s.uncompiled.length > 0) {
      console.log("\nUncompiled:");
      s.uncompiled.slice(0, 20).forEach((p: string) => console.log(`  ${p}`));
      if (s.uncompiled.length > 20) console.log(`  ... and ${s.uncompiled.length - 20} more`);
    }
  });

program
  .command("compile [path]")
  .description("Compile a file (or all uncompiled) using LLM. Extracts topic/normalizedText/concepts/aliases for better search.")
  .option("-a, --all", "Compile all uncompiled files")
  .option("-l, --limit <n>", "Max files for --all", "10")
  .option("-s, --source <path>", "Source to compile (with --all)")
  .option("-m, --model <id>", "LLM model (default: deepseek-chat)")
  .option("-f, --force", "Recompile even if already compiled")
  .action(async (path?: string, opts?: any) => {
    const compileOpts = { model: opts?.model, force: opts?.force };
    if (opts?.all) {
      const r = await engine().compileAll(selectedId(opts?.source), parseInt(opts?.limit) || 10, compileOpts);
      console.log(`Compiled: ${r.compiled}, Skipped: ${r.skipped}, Failed: ${r.failed}`);
      r.msgs.forEach((m: string) => console.log(m));
      return;
    }
    if (!path) { console.log("Usage: pwiki compile <path> | pwiki compile --all"); return; }
    const r = await engine().compileFile(path, { ...compileOpts, source: selectedId(opts?.source) });
    console.log(r.msg);
  });

program
  .command("llm")
  .description("Show LLM configuration")
  .action(() => {
    const info = engine().llmInfo;
    console.log(`API Base: ${info.apiBase}`);
    console.log(`Model:    ${info.model}`);
    console.log(`API Key:  ${info.hasKey ? "set" : "NOT SET"}`);
  });

// ═══════════════ model ═══════════════

program
  .command("model-download")
  .description("Download embedding model (~130MB)")
  .option("-m, --model <id>", "Model id", "bge-base-zh-v1.5")
  .action(async (opts: any) => {
    const models = engine().listModels();
    const model = models.find((candidate) => candidate.id === opts.model) || models[0];
    console.log("Downloading model: " + model.name);
    console.log("   Size: ~" + Math.round(model.int8Size / 1e6) + "MB");

    const result = await engine().downloadModel(opts.model);
    if (result.ok) {
      console.log("OK " + result.msg);
      console.log("\nNow enable semantic search: pwiki semantic on");
    } else {
      console.log("FAIL " + result.msg);
    }
  });

program
  .command("models")
  .description("List available embedding models")
  .action(() => {
    console.log("Available embedding models:\n");
    for (const m of engine().listModels()) {
      console.log("  " + m.id);
      console.log("    " + m.name + " — " + m.description);
      console.log("    dim=" + m.dim + ", pooling=" + (m.pooling || "mean") + ", dtype=" + (m.dtype || "q8") + ", max=" + m.maxTokens + " tok\n");
    }
  });

program
  .command("model-register <path>")
  .description("Register a user-provided local Transformers.js ONNX embedding model")
  .requiredOption("--id <id>", "Model id used by semantic on --use-model")
  .option("--name <name>", "Display name")
  .requiredOption("--dim <n>", "Embedding dimension")
  .option("--max-tokens <n>", "Maximum input tokens", "512")
  .option("--pooling <type>", "Pooling: mean or last_token", "mean")
  .option("--dtype <type>", "ONNX dtype: fp32, fp16, q4, q4f16, q8, int8, uint8, or bnb4", "fp32")
  .option("--query-instruction <text>", "Instruction applied to queries only")
  .action((path: string, opts: any) => {
    try {
      const model = engine().registerEmbeddingModel({
        id: opts.id,
        name: opts.name,
        path,
        dim: Number(opts.dim),
        maxTokens: Number(opts.maxTokens),
        pooling: opts.pooling as EmbeddingPooling,
        dtype: opts.dtype as EmbeddingDtype,
        queryInstruction: opts.queryInstruction,
      });
      console.log(`Registered: ${model.id}`);
      console.log(`Config:     ${join(program.opts().dir, "embedding-models.json")}`);
      console.log(`Next:       pwiki semantic on --use-model ${model.id}`);
    } catch (error: any) {
      console.log(`FAIL ${error?.message || String(error)}`);
    }
  });

// ═══════════════ setup ═══════════════

program
  .command("setup")
  .description("Initialize: download model + enable semantic search")
  .option("-m, --model <id>", "Model id", "bge-base-zh-v1.5")
  .action(async (opts: any) => {
    const modelId = opts.model;
    const models = engine().listModels();
    const model = models.find((candidate) => candidate.id === modelId) || models[0];

    await engine().checkSemanticRuntime();
    console.log("=== Pwiki Setup ===");
    console.log("Model: " + model.name + " (" + modelId + ")\n");

    console.log("[1/2] Downloading model...");
    const dlResult = await engine().downloadModel(modelId);
    if (!dlResult.ok) { console.log("FAIL " + dlResult.msg); return; }
    console.log("OK " + dlResult.msg);

    console.log("[2/2] Enabling semantic search...");
    const semResult = await engine().enableSemantic(modelId);
    if (!semResult.ok) { console.log("FAIL " + semResult.msg); return; }
    console.log("OK " + semResult.msg);

    console.log("\nSetup complete! Now load your notes:");
    console.log("  pwiki load <directory>");
    console.log("  pwiki refresh     # build embeddings for semantic and hybrid search");
  });

void program.parseAsync().catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes("--json")) console.log(JSON.stringify({ error: message }));
  else console.error(message);
  process.exitCode = 1;
});
