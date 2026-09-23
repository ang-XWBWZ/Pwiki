# Pwiki 开发规范

> 踩过的坑，别再踩。

## 1. JSON 文件禁止用 `ConvertTo-Json`

PowerShell 的 `ConvertTo-Json` 会破坏 UTF-8：

| 原始 | 被转成 |
|------|--------|
| `—` (em dash) | `\u2014`（乱码） |
| `>=` | `\u003e`（无效 JSON） |

**规则**：修改 `package.json` 只用 `write` / `edit` 工具，**绝不**让脚本碰 JSON 内容。版本号手动改。

## 2. 发布脚本只做三件事

```powershell
cd core   ; npx tsc ; npm publish --access public
cd ..\cli ; npx tsc ; npm publish --access public
cd ..\mcp ; npx tsc ; npm publish --access public
```

不要加：版本号自动 bump、预检查、错误格式化、彩色输出。越简单越不坏。

## 3. npm 命令行不重定向 stderr

`2>&1` 或 `2>$null` 会吞掉 npm 的浏览器认证交互。

## 4. 发布前先本地验证

```powershell
.\dev-install.ps1          # 装到全局
pwiki --version             # 能启动
pwiki setup                 # 初始化
pwiki load <测试目录>        # 加载
pwiki refresh               # 生成 embedding
pwiki search "test" -s      # 语义搜索有结果
```

都通过才发。

## 5. 模块级状态变量要同步

`embedder.ts` 中 `currentModel` 是模块级变量，`initialize()` 原代码只在 `pipeline` 存在时才同步：

```typescript
// ❌ 旧：首次 init 不更新
if (pipeline && currentModel !== wanted) { ... }

// ✅ 新：任何情况都同步
if (currentModel !== wanted) { ... }
```

**规则**：模块级缓存在任何状态变更路径上都要同步，不能依赖"某个条件成立才更新"。

## 6. CLI `setup` 命令参数要透传

```typescript
// ❌ setup 调 enableSemantic() 不传 modelId，选非默认模型时路径不匹配
const semResult = await engine().enableSemantic();

// ✅ 传入
const semResult = await engine().enableSemantic(modelId);
```

## 7. README 写清楚时序

`load` → 关键词搜索立即可用  
`refresh` → 语义/混合搜索才有效  

不能在快速开始里暗示 `setup → load → search --hybrid` 一步到位。

## 8. MCP 工具描述 = 唯一文档

用户 `npm i -g` 后没有 README。AI 客户端只看 `tools/list` 返回的描述。

**规则**：
- `wiki_status` 描述必须说 "Call this first"，并给出分支引导（sources=0→load, semantic=OFF→enable, embeddings<files→refresh）
- `wiki_load` 描述必须说 "After loading, call wiki_refresh"
- `wiki_refresh` 描述必须说 "Required after wiki_load for hybrid/semantic"
- `wiki_search` 描述必须说 "Use wiki_read_entry on top results"
- 每个工具的 description 要包含：**前置条件** 和 **下一步**
- `wiki_list_models` 等查询接口返回结构化 JSON，不返回纯文本
- `wiki_compile_status` 结果超 20 条要截断 + 提示条数
- stdout 只输出 JSON-RPC，不要 console.error 日志
- 测试用文件重定向 `> file.txt`，避免 cmd.exe GBK 编码干扰
- CLI 与 MCP 的默认搜索模式必须一致（hybrid）

## 9. workspace 子包 node_modules 缓存陷阱

`npm install` 在子包目录（mcp/、cli/）执行时，npm 可能把依赖安装到子包本地 `node_modules/`，而不是 workspace 根。之后 `tsc` 读到的是本地缓存的旧 `.d.ts`，而不是最新的本地源码。

**规则**：
- 改 core 的 API 签名后，检查 `cli/node_modules/@llangtop` 和 `mcp/node_modules/@llangtop` 是否存在
- 如果存在，`rmdir /s /q` 删掉，让它回退到 workspace 根 symlink
- 或者用 `tsc -b -f` 从项目根编译（不含单独子包的 `npm install`）

## 10. LLM 编译配置规则

- API Key: 优先 `LLM_API_KEY`，兼容 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY`
- API Base: 优先 `LLM_API_BASE`，否则根据 Key 自动推断（DeepSeek vs OpenAI）
- Model: 优先工具参数 `model`，否则 `LLM_MODEL` 环境变量，最后默认 `deepseek-chat`
- 编译默认**跳过已编译文件**（`force: true` 覆盖）
- 编译结果存入 `compiled/<relPath>.json` + `vectors.json###llm`，**不修改原文和 AST 块**
