import { WikiEngine } from "@llangtop/pwiki-core";
import { basename } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region lib/types/errors.js
var PwikiError = class extends Error {
	code;
	retryable;
	constructor(code, message, retryable = false) {
		super(message);
		this.code = code;
		this.retryable = retryable;
		this.name = "PwikiError";
	}
};
function errorJson(error) {
	if (error instanceof PwikiError) return {
		code: error.code,
		message: error.message,
		retryable: error.retryable
	};
	return {
		code: "INTERNAL",
		message: "Pwiki operation failed",
		retryable: true
	};
}
//#endregion
//#region lib/types/service.js
function sourceId(entry, engine) {
	return engine.sourceRefs.find((source) => source.path === entry.sourceDir)?.id ?? entry.sourceDir;
}
var PwikiService = class {
	engine;
	maxResults;
	maxContentChars;
	constructor(config = {}) {
		this.engine = new WikiEngine({
			basePath: config.basePath,
			modelId: config.modelId,
			backgroundEmbeddings: config.backgroundEmbeddings ?? true
		});
		this.maxResults = Math.max(1, config.maxResults ?? 20);
		this.maxContentChars = Math.max(1, config.maxContentChars ?? 4e4);
	}
	status() {
		return this.engine.status();
	}
	listSources() {
		return this.engine.sourceRefs.map((source) => ({
			id: source.id,
			name: source.name,
			fileCount: this.engine.listFiles(source.id).length
		}));
	}
	listFiles(source, pathPrefix = "", limit = this.maxResults) {
		if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1) throw new PwikiError("INVALID_REQUEST", "limit must be a positive integer");
		if (source.trim() === "") throw new PwikiError("INVALID_REQUEST", "source is required");
		if (pathPrefix.includes("..")) throw new PwikiError("INVALID_PATH", "pathPrefix must stay inside the source");
		if (!this.engine.sourceRefs.some((candidate) => candidate.id === source || candidate.name === source || candidate.path === source)) throw new PwikiError("SOURCE_NOT_FOUND", "source was not found");
		const entries = this.engine.listFiles(source, pathPrefix);
		const normalizedPrefix = pathPrefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
		const directories = /* @__PURE__ */ new Map();
		for (const entry of entries) {
			const relative = normalizedPrefix && entry.relPath.startsWith(`${normalizedPrefix}/`) ? entry.relPath.slice(normalizedPrefix.length + 1) : entry.relPath;
			const first = relative.split("/")[0];
			if (relative.includes("/")) {
				const relPath = normalizedPrefix ? `${normalizedPrefix}/${first}` : first;
				directories.set(relPath, {
					sourceId: source,
					relPath,
					name: first,
					kind: "directory"
				});
			}
		}
		const fileItems = entries.filter((entry) => {
			return !(normalizedPrefix && entry.relPath.startsWith(`${normalizedPrefix}/`) ? entry.relPath.slice(normalizedPrefix.length + 1) : entry.relPath).includes("/");
		}).map((entry) => ({
			sourceId: source,
			relPath: entry.relPath,
			name: basename(entry.relPath),
			kind: "file",
			title: entry.title,
			tags: [...entry.tags],
			mtime: entry.mtime
		}));
		const allItems = [...directories.values(), ...fileItems].sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1);
		const items = allItems.slice(0, Math.min(limit, this.maxResults));
		return {
			sourceId: source,
			pathPrefix,
			items,
			total: allItems.length,
			truncated: allItems.length > items.length
		};
	}
	async search(request) {
		if (request.query.trim() === "") throw new PwikiError("INVALID_REQUEST", "query must not be empty");
		if (request.pathPrefix && !request.source) throw new PwikiError("INVALID_REQUEST", "pathPrefix requires source");
		const mode = request.mode ?? "hybrid";
		const hits = await this.engine.search(request.query, mode, {
			source: request.source,
			pathPrefix: request.pathPrefix
		});
		const limit = Math.max(1, Math.min(request.limit ?? this.maxResults, this.maxResults));
		const page = Math.max(1, request.page ?? 1);
		const results = hits.slice((page - 1) * limit, page * limit).map((hit) => {
			const resolved = hit.sourceId ?? request.source ?? this.engine.sourceRefs.find((source) => source.path === hit.sourceDir)?.id;
			if (!resolved) throw new PwikiError("INTERNAL", "search result has no source reference");
			const { sourceDir: _sourceDir, ...publicHit } = hit;
			return {
				...publicHit,
				sourceId: resolved
			};
		});
		const status = this.engine.status();
		return {
			query: request.query,
			mode,
			results,
			total: hits.length,
			source: request.source,
			pathPrefix: request.pathPrefix,
			status: {
				semantic: status.semantic,
				embeddings: status.embeddings,
				files: status.files
			}
		};
	}
	readEntry(source, relPath) {
		if (!source.trim() || !relPath.trim()) throw new PwikiError("INVALID_REQUEST", "source and relPath are required");
		if (relPath.includes("..") || relPath.startsWith("/")) throw new PwikiError("INVALID_PATH", "relPath must stay inside the source");
		const result = this.engine.readEntry(relPath, source);
		if (!result) return null;
		const content = result.content.slice(0, this.maxContentChars);
		return {
			sourceId: sourceId(result.entry, this.engine),
			relPath: result.entry.relPath,
			title: result.entry.title,
			tags: [...result.entry.tags],
			content,
			truncated: result.content.length > content.length
		};
	}
	readChunk(source, relPath, chunkIndex) {
		if (!Number.isInteger(chunkIndex) || chunkIndex < 0) throw new PwikiError("INVALID_REQUEST", "chunkIndex must be a non-negative integer");
		return this.engine.readChunk(relPath, chunkIndex, source);
	}
	readContext(source, relPath, chunkIndex, before = 1, after = 1) {
		return this.engine.readChunkContext(relPath, chunkIndex, before, after, source);
	}
};
//#endregion
//#region lib/types/tools.js
const jsonOutput = {
	schema: { type: "json" },
	render: (_args, value) => [{
		type: "text",
		text: JSON.stringify(value)
	}]
};
/** Register model-facing read-only Pwiki tools against one service instance. */
function registerPwikiTools(ctx, service, config) {
	const maxResults = Math.max(1, config.maxResults ?? 20);
	ctx.tools.register(defineTool({
		name: "pwiki_status",
		description: "Call this first. Inspect Pwiki sources and readiness before using other Pwiki tools; refresh semantic/hybrid indexes when needed.",
		parameters: {},
		output: jsonOutput,
		execute: async () => service.status()
	}));
	ctx.tools.register(defineTool({
		name: "pwiki_list_files",
		description: "Call pwiki_status first, then list Markdown files in a strict source-relative scope. Use sourceId plus relPath with pwiki_read next.",
		parameters: {
			source: {
				type: "string",
				required: true
			},
			pathPrefix: { type: "string" },
			limit: { type: "number" }
		},
		output: jsonOutput,
		execute: async (args) => service.listFiles(args.source, args.pathPrefix, Math.min(args.limit ?? maxResults, maxResults))
	}));
	ctx.tools.register(defineTool({
		name: "pwiki_search",
		description: "Call pwiki_status first, then search mounted Pwiki knowledge. Default mode is hybrid; use returned sourceId and relPath with pwiki_read next.",
		parameters: {
			query: {
				type: "string",
				required: true
			},
			mode: {
				type: "string",
				enum: [
					"keyword",
					"semantic",
					"hybrid"
				]
			},
			source: { type: "string" },
			pathPrefix: { type: "string" },
			page: { type: "number" },
			limit: { type: "number" }
		},
		output: jsonOutput,
		execute: async (args) => service.search({
			...args,
			limit: Math.min(args.limit ?? maxResults, maxResults)
		})
	}));
	ctx.tools.register(defineTool({
		name: "pwiki_read",
		description: "Read one indexed Markdown entry by exact sourceId and relPath. Call pwiki_search or pwiki_list_files first; next use pwiki_read_chunk for focused evidence.",
		parameters: {
			source: {
				type: "string",
				required: true
			},
			relPath: {
				type: "string",
				required: true
			}
		},
		output: jsonOutput,
		execute: async (args) => service.readEntry(args.source, args.relPath)
	}));
	ctx.tools.register(defineTool({
		name: "pwiki_read_chunk",
		description: "Read one focused indexed chunk using sourceId, relPath, and chunkIndex from pwiki_search. Next use pwiki_read_context for adjacent evidence.",
		parameters: {
			source: {
				type: "string",
				required: true
			},
			relPath: {
				type: "string",
				required: true
			},
			chunkIndex: {
				type: "number",
				required: true
			}
		},
		output: jsonOutput,
		execute: async (args) => service.readChunk(args.source, args.relPath, args.chunkIndex)
	}));
	ctx.tools.register(defineTool({
		name: "pwiki_read_context",
		description: "Read a matched chunk and bounded neighbors. Use sourceId, relPath, and chunkIndex from pwiki_search; this is read-only.",
		parameters: {
			source: {
				type: "string",
				required: true
			},
			relPath: {
				type: "string",
				required: true
			},
			chunkIndex: {
				type: "number",
				required: true
			},
			before: { type: "number" },
			after: { type: "number" }
		},
		output: jsonOutput,
		execute: async (args) => service.readContext(args.source, args.relPath, args.chunkIndex, args.before, args.after)
	}));
}
//#endregion
//#region lib/types/remote.js
/** Host-owned Pwiki service for the ordinary independent-plugin path. */
var PwikiGateway = class {
	service;
	constructor(ctx, config = {}) {
		this.service = new PwikiService(config);
		const disposeService = ctx.provide("pwiki", this.service);
		registerPwikiTools(ctx, this.service, config);
		ctx.effect(() => async () => {
			disposeService();
			await this.service.engine.dispose();
		}, "pwiki-dsh: dispose");
	}
};
//#endregion
//#region lib/types/rpc.js
/** Register Pwiki on DSH's ordinary Host Connection channel. */
function registerPwikiConnectionRpc(connection, service) {
	return connection.rpc.handle("/pwiki", async (endpoint, payload, signal) => {
		try {
			return await dispatchPwikiRpc(endpoint, payload && typeof payload === "object" && "args" in payload ? payload.args : payload, signal, service);
		} catch (error) {
			return {
				ok: false,
				error: {
					...errorJson(error),
					details: {}
				}
			};
		}
	}, { authority: "trusted-host" });
}
async function dispatchPwikiRpc(endpoint, args, signal, service) {
	if (signal.aborted) return {
		ok: false,
		error: {
			code: "cancelled",
			message: "Pwiki request was cancelled",
			details: {}
		}
	};
	switch (endpoint) {
		case "status": return {
			ok: true,
			value: service.status()
		};
		case "sources": return {
			ok: true,
			value: service.listSources()
		};
		case "files": return {
			ok: true,
			value: service.listFiles(asObject(args).source, asObject(args).pathPrefix, asObject(args).limit)
		};
		case "search": return {
			ok: true,
			value: await service.search(asObject(args))
		};
		case "entry": return {
			ok: true,
			value: service.readEntry(asObject(args).source, asObject(args).relPath)
		};
		case "chunk": return {
			ok: true,
			value: service.readChunk(asObject(args).source, asObject(args).relPath, asObject(args).chunkIndex)
		};
		case "context": return {
			ok: true,
			value: service.readContext(asObject(args).source, asObject(args).relPath, asObject(args).chunkIndex, asObject(args).before, asObject(args).after)
		};
		default: return {
			ok: false,
			error: {
				code: "bad-request",
				message: `Unknown Pwiki endpoint: ${endpoint}`,
				details: {}
			}
		};
	}
}
function asObject(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Pwiki RPC args must be an object");
	return value;
}
const PWIKI_RPC_METHODS = [
	"pwiki.status",
	"pwiki.sources",
	"pwiki.files",
	"pwiki.search",
	"pwiki.entry",
	"pwiki.chunk",
	"pwiki.context"
];
/** Register only JSON-shaped package-private calls for a DSH Client half. */
function registerPwikiRpc(harness, service) {
	const safe = (handler) => async (args) => {
		try {
			return await handler(args);
		} catch (error) {
			return {
				ok: false,
				error: errorJson(error)
			};
		}
	};
	const disposers = [
		harness.handle("pwiki.status", safe(() => service.status())),
		harness.handle("pwiki.sources", safe(() => service.listSources())),
		harness.handle("pwiki.files", safe((args) => service.listFiles(args.source, args.pathPrefix, args.limit))),
		harness.handle("pwiki.search", safe((args) => service.search(args))),
		harness.handle("pwiki.entry", safe((args) => service.readEntry(args.source, args.relPath))),
		harness.handle("pwiki.chunk", safe((args) => service.readChunk(args.source, args.relPath, args.chunkIndex))),
		harness.handle("pwiki.context", safe((args) => service.readContext(args.source, args.relPath, args.chunkIndex, args.before, args.after)))
	];
	return () => {
		for (const dispose of disposers) dispose();
	};
}
//#endregion
//#region lib/types/plugin.js
/** Backward-compatible static plugin factory; new DSH composition uses host-plugin.ts. */
function applyPwikiDsh(ctx, config = {}) {
	return new PwikiGateway(ctx, config).service;
}
function plugin(config = {}) {
	return {
		name: "pwiki-dsh",
		inject: ["tools"],
		apply(ctx) {
			applyPwikiDsh(ctx, config);
		}
	};
}
//#endregion
//#region lib/types/host-plugin.js
const name = "pwiki-dsh";
const inject = ["tools", "connection"];
/** Static Host package entry. PwikiGateway owns the Service and Typert Remote face. */
function apply(ctx, config = {}) {
	const gateway = new PwikiGateway(ctx, config);
	const disposeRpc = registerPwikiConnectionRpc(ctx.connection, gateway.service);
	ctx.effect(() => disposeRpc, "pwiki-dsh: connection RPC");
}
//#endregion
//#region lib/types/client.js
const initialState = () => ({
	status: "idle",
	pathPrefix: "",
	sources: []
});
/** Browser controller backed by the generated DSH Remote namespace. */
var PwikiBrowserController = class {
	remote;
	state = initialState();
	listeners = /* @__PURE__ */ new Set();
	generation = 0;
	constructor(remote) {
		this.remote = remote;
	}
	getState() {
		return this.state;
	}
	subscribe(listener) {
		this.listeners.add(listener);
		listener(this.state);
		return () => this.listeners.delete(listener);
	}
	async open() {
		const generation = ++this.generation;
		this.update({
			status: "loading",
			error: void 0
		});
		try {
			const [sourcesResult, statusResult] = await Promise.all([this.remote.sources(), this.remote.status()]);
			const sources = this.unwrap(sourcesResult);
			if (generation !== this.generation) return;
			const sourceId = this.state.sourceId && sources.some((source) => source.id === this.state.sourceId) ? this.state.sourceId : sources[0]?.id;
			this.update({
				status: "ready",
				sources,
				sourceId,
				pathPrefix: "",
				files: void 0,
				entry: void 0,
				search: void 0
			});
			if (sourceId) await this.loadFiles(sourceId, "");
		} catch (error) {
			if (generation === this.generation) this.fail(error);
		}
	}
	async selectSource(sourceId) {
		await this.loadFiles(sourceId, "");
	}
	async openDirectory(pathPrefix) {
		if (this.state.sourceId) await this.loadFiles(this.state.sourceId, normalizePrefix(pathPrefix));
	}
	async openEntry(relPath) {
		if (!this.state.sourceId) return;
		const generation = ++this.generation;
		this.update({
			status: "loading",
			entry: void 0,
			error: void 0
		});
		try {
			const entry = this.unwrap(await this.remote.entry(this.state.sourceId, relPath));
			if (generation === this.generation) this.update({
				status: "ready",
				entry
			});
		} catch (error) {
			if (generation === this.generation) this.fail(error);
		}
	}
	async search(query, mode = "hybrid") {
		if (!this.state.sourceId || query.trim() === "") return;
		const generation = ++this.generation;
		this.update({
			status: "loading",
			error: void 0
		});
		try {
			const result = this.unwrap(await this.remote.search({
				query,
				mode,
				source: this.state.sourceId,
				...this.state.pathPrefix ? { pathPrefix: this.state.pathPrefix } : {}
			}));
			if (generation === this.generation) this.update({
				status: "ready",
				search: result
			});
		} catch (error) {
			if (generation === this.generation) this.fail(error);
		}
	}
	dispose() {
		this.generation++;
		this.listeners.clear();
	}
	async loadFiles(sourceId, pathPrefix) {
		const generation = ++this.generation;
		this.update({
			status: "loading",
			sourceId,
			pathPrefix,
			files: void 0,
			entry: void 0,
			search: void 0,
			error: void 0
		});
		try {
			const files = this.unwrap(await this.remote.files(sourceId, pathPrefix));
			if (generation === this.generation) this.update({
				status: "ready",
				files
			});
		} catch (error) {
			if (generation === this.generation) this.fail(error);
		}
	}
	unwrap(result) {
		if (!result.ok) throw new Error(result.error?.message ?? "Pwiki Remote request failed");
		return result.value;
	}
	update(patch) {
		this.state = {
			...this.state,
			...patch
		};
		for (const listener of this.listeners) listener(this.state);
	}
	fail(error) {
		this.update({
			status: "error",
			error: error instanceof Error ? error.message : String(error)
		});
	}
};
function normalizePrefix(value) {
	return value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}
//#endregion
export { PWIKI_RPC_METHODS, PwikiBrowserController, PwikiError, PwikiService, apply, applyPwikiDsh, errorJson, inject, name, plugin, registerPwikiConnectionRpc, registerPwikiRpc };
