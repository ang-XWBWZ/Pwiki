# @llangtop/pwiki-core

Pwiki 的本地 Markdown 索引、检索与项目记忆引擎。Core、CLI、MCP 和应用适配器共享同一份知识源。1.4.0 增加带行号和文档哈希的项目上下文、决策复核、变动预览和增量刷新。

## 安装

需要 Node.js 22 或更高版本。

```bash
npm install @llangtop/pwiki-core@1.4.0
```

## 用法

```typescript
import { WikiEngine } from "@llangtop/pwiki-core";

const engine = new WikiEngine(); // WIKI_HOME 或当前用户的 ~/.pwiki

// 加载数据源
const directory = "/path/to/notes";
engine.addSource(directory);
await engine.loadSource(directory, { keywordOnly: true });
const [source] = engine.sourceRefs.filter(item => item.path === directory);
if (!source) throw new Error("Choose an existing absolute Markdown directory.");
const keywords = await engine.search("部署流程", "keyword", { source: source.id });

// 加载后关键词立即可用。语义和混合检索需要先启用模型并刷新。
const enabled = await engine.enableSemantic("bge-base-zh-v1.5");
if (!enabled.ok) throw new Error(enabled.msg);
await engine.refreshSource(source.id);

// 限定到物理数据源分片和源内路径。无结果时不会回退全局。
const scopedHits = await engine.search("部署流程", "hybrid", {
  source: source.id,
  pathPrefix: "技术",
});

// 搜索结果携带 sourceId；读取时继续传入，避免同名相对路径歧义。
const top = scopedHits[0];
if (top) console.log(engine.readEntry(top.relPath, top.sourceId)?.content);
```

### Project context

Use one registered source per brief. If there is only one source, the selector can be omitted. With no query, the result includes saved decisions, review states and suggested files. The default budget covers 3000 UTF-16 code units of passages and decision text.

```ts
const result = await engine.context({ source: source.id, query: "部署流程", budget: 1500 });
const passage = result.passages[0];
// Call only after the user has reviewed the passage and supplied a decision.
function saveDecision(approvedDecision: string) {
  if (!passage) throw new Error("Choose a cited passage first.");
  return engine.remember({ key: "deployment", decision: approvedDecision, citation: passage.citation });
}
const overview = await engine.context({ source: source.id });
```

The source file is re-read and checked against its indexed SHA-256 before quotation. An older index without hashes needs a refresh. A changed or missing source suppresses the saved decision in the overview. Replacing a decision requires its previous revision. The check is optimistic and does not lock other processes. Run separate wiki homes in separate processes when serving them concurrently.

Use `await engine.checkChanges(source.id)` to compare the selected directory with its index without updating stored data or cached text. `await engine.refreshSource(source.id)` applies changed postings and deletions in one SQLite transaction. The returned report includes counts, up to 20 changed paths, the index operation and generated chunk count. Use `{ full: true }` for a complete keyword rebuild after changing the tokenizer. Both paths read the Markdown contents, including files whose timestamps were preserved. Symbolic links are skipped.

### Dedicated knowledge areas

`WikiEngine` also maintains dedicated Markdown files under
`<WIKI_HOME>/areas/<areaId>.md`. These files are domain-context entry points, not
loaded sources: writing one does not update BM25, embeddings, manifests, or run
an internal query loop.

```typescript
const area = engine.writeKnowledgeArea(
  "ami/dlms",
  "# AMI / DLMS\n\n## Content map\n\n## Special knowledge\n",
);

console.log(area.id, area.contentHash);
console.log(engine.readKnowledgeArea("ami/dlms")?.content);
console.log(engine.listKnowledgeAreas());
```

The public mutation is complete replacement semantics. Callers should read the
returned `contentHash` or read the file back after an external write. Area IDs
are relative, may contain nested segments, and reject absolute paths, parent
segments, and symlinked directories.

### Optional Cross-Encoder reranking

`engine.search(query, "hybrid")` can optionally rerank the final global RRF candidates. It is
disabled by default and has no model-loading path until `config.json` contains
`reranker.enabled: true`. Configure it through `setRerankerConfig()` or the CLI:

```ts
import { setRerankerConfig } from "@llangtop/pwiki-core";

setRerankerConfig({ enabled: true, dtype: "int8", inputTopK: 20, outputTopK: 10 });
```

`SearchHit.score` and `semanticScore` remain untouched; reranked hits add `rerankerScore` and
`originalRank`. Errors in this optional layer return the original Hybrid/RRF ranking.

CRUD 默认在返回前完成单文件 BM25 增量更新，并等待该文件的向量更新，保持一次性
CLI/脚本的原有完成语义。常驻服务可启用后台向量队列：

CRUD 写操作使用已加载的数据源路径；未注册的数据源不会被隐式创建或写入。
写入路径是 source-relative Markdown 路径，省略 `.md` 时自动补全，大小写变体会
规范化为小写 `.md`。省略 source selector 的单文件 rename/move/delete 仍兼容，
但当多个 source 命中同名路径时会拒绝操作，要求显式传入 source。

```typescript
const engine = new WikiEngine({
  backgroundEmbeddings: true,
});

await engine.modifyEntry(sourcePath, "docs/api.md", newContent);
// 此时 BM25 已可检索；向量任务在后台按文件合并执行。
console.log(engine.backgroundVectorStatus());
await engine.waitForBackgroundTasks(); // 关闭常驻进程前可显式排空
```

每个数据源的文件索引、BM25、向量和 manifest 分别存放在
`<WIKI_HOME>/sources/<sourceId>/`。指定 `source` 后只打开对应分片；
`pathPrefix` 会在 BM25 评分和向量相似度计算之前过滤候选。
BM25 使用标准未加密的 `bm25.sqlite3`；v3 JSON 快照会在首次访问时自动导入并保留。

## 主要导出

| 导出 | 类型 | 说明 |
|------|------|------|
| `WikiEngine` | class | 唯一对外 API |
| `SearchScope` | type | 数据源和源内路径检索边界 |
| `SourceRef` | type | 稳定数据源 ID、名称和路径 |
| `keywordSearch` | function | 关键词搜索 |
| `semanticSearch` | function | 语义搜索 |
| `hybridSearch` | function | RRF 混合搜索 |
| `embed` | function | 文本 → 向量 |
| `cosineSimilarity` | function | 余弦相似度 |
| `MODELS` | array | 内置嵌入模型列表 |
