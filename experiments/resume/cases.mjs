// Each row specifies one reference passage. Other passages may also answer the question.
// Keep the labels out of both retrieval and passage selection.
export const cases = [
  ["wiki_configure_reranker 什么时候加载模型", "mcp/README.md", "不会立即下载或加载模型"],
  ["wiki_modify_entry 回读仓库原文 contentHash", "mcp/README.md", "回读并校验 `contentHash`"],
  ["pathPrefix 找不到结果会回退吗", "mcp/README.md", "限定检索没有结果时不会回退到全局数据"],
  ["pwiki search 如何指定目录", "cli/README.md", "--path-prefix"],
  ["pwiki compile 如何强制重编", "cli/README.md", "--force"],
  ["搜索历史保存在哪里", "webpage/README.md", "浏览器 `localStorage`"],
  ["网页刷新后能恢复多少条搜索历史", "webpage/README.md", "恢复最近 8 条历史"],
  ["API 领域知识文件写权限", "api/README.md", "allowKnowledgeAreaManagement"],
  ["How do reranker errors affect RRF ranking?", "core/README.md", "return the original Hybrid/RRF ranking"],
  ["多个 source 同名路径如何处理", "core/README.md", "拒绝操作，要求显式传入 source"],
  ["模型缓存目录用什么环境变量", "README.md", "WIKI_MODELS_DIR"],
  ["为什么不用 mtime 判断文件变化", "README.md", "文件时间戳被复制工具保留"],
];

// Separate controls: the requested text itself should be visible.
export const lookups = [
  ["allowKnowledgeAreaManagement", "api/README.md"],
  ["wiki_read_context", "mcp/README.md"],
  ["WIKI_MODELS_DIR", "README.md"],
  ["--path-prefix", "cli/README.md"],
  ["backgroundVectorStatus", "core/README.md"],
  ["localStorage", "webpage/README.md"],
  ["semanticScore", "core/README.md"],
  ["contentHash", "mcp/README.md"],
].map(([query, file]) => [query, file, query]);
