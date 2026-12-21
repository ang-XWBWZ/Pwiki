# @llangtop/pwiki-cli

在终端查询本地 Markdown、恢复项目决策、核对引用，并生成适合本机的 MCP 客户端配置。需要 Node.js 22 或更高版本。

## 安装

```bash
npm install -g @llangtop/pwiki-cli@1.6.0 @llangtop/pwiki-mcp@1.6.0
pwiki --version
```

## 命令

只在终端使用时可以单独安装 CLI。`pwiki connect` 需要在同一安装环境中找到 MCP 包，默认只打印结果，不修改客户端；显式指定 `--write` 才修改严格 JSON 配置。进入已有 Markdown 文档的目录后即可运行下面的示例。

```bash
pwiki connect .
pwiki load .
pwiki status --json
pwiki context "项目如何构建" -k --source .
pwiki resume --source .
```

加载后关键词立即可用。1.6.0 的语义运行库是可选的。先在同一 npm prefix 中安装 `@huggingface/transformers@^3`；要启用语义和混合检索，执行 `pwiki setup` 后再执行 `pwiki refresh <ID>`。外部修改文件后也要刷新。默认搜索模式为 hybrid，语义关闭时仍可获得关键词结果。

### 接手已有任务

先用 `pwiki resume --source <ID> --json` 查看任务摘要。按意图选定后传 `--task <taskId>`，不要按时间猜测。用 `--task-offset <nextTaskOffset>` 翻页，`--include-closed` 查已结束任务。只查决策用 `--project-only`。纪要写入由 MCP 的 `wiki_checkpoint` 完成。

从仓库根目录运行时，将 `pwiki` 换成 `node cli/dist/index.js`。

### 保存一次经过核实的决策

先检查 `pwiki context "问题" --source <ID> --json` 返回的 `passages`。确认原文后从同一个 citation 复制 sourceId、path、行号和 contentHash。

```bash
pwiki remember verify "写入后回读并检查哈希" --source <ID> --path docs/guide.md --lines 12-14 --hash <contentHash>
pwiki resume --source <ID> --json
```

替换已保存的决策时需要 `--previous-revision <revision>`。文件变化后，旧结论将标记为待检查。刷新无法自动认可原结论。详见 [MCP 项目上下文说明](https://github.com/ang-XWBWZ/Pwiki/blob/main/mcp/README.md#返回项目)。

### 常用命令

```bash
# 初始化
pwiki setup                        # 下载模型 + 启用语义

# 数据源
pwiki load <目录>                  # 加载
pwiki unload                       # 查看 / 卸载
pwiki status --check <ID>          # 只读查看增删改
pwiki refresh <ID>                 # 更新变动文档，补齐已启用的向量
pwiki refresh <ID> --full          # 完整重建关键词索引

# 搜索（默认混合模式）
pwiki search "关键词"              # 混合
pwiki search "xxx" -k              # 关键词
pwiki search "xxx" -s              # 语义
pwiki search "xxx" -f              # 全文
pwiki search "xxx" -p 2            # 第 2 页
pwiki search "xxx" --source <ID> --path-prefix "docs"

# 条目
pwiki read <路径>                  # 读全文
pwiki read <路径> --source <ID>    # 精确读取指定源内的同名路径
pwiki create <源> <文件>.md -t "标题" --tags "a,b"

# 领域知识文件（位于 <WIKI_HOME>/areas，不参与 source 索引）
pwiki area list
pwiki area read <areaId>
pwiki area write <areaId> --file <UTF-8 Markdown 文件>
pwiki area write <areaId> --content "# 领域知识"

# 模型
pwiki models                       # 列表
pwiki model-download -m bge-m3     # 下载
pwiki model-register ~/.pwiki/models/qwen3-local --id qwen3-local-q8 --dim 1024 --max-tokens 8192 --pooling last_token --dtype q8
pwiki semantic on / off            # 开关

# LLM 编译（提升搜索质量，需 API Key）
pwiki compile-status               # 查看
pwiki compile <路径>               # 编译单个
pwiki compile --all                # 批量
pwiki compile --all -m gpt-4o      # 指定模型
pwiki compile <路径> --force        # 强制重编
pwiki llm                          # LLM 配置

# 状态
pwiki status                       # 数据源 / 向量 / 质心 / 模型
pwiki info                         # status 的便捷别名
```

## 环境变量

| 变量 | 用途 |
|------|------|
| `WIKI_HOME` | 数据目录（默认 `~/.pwiki`） |
| `WIKI_SOURCE` | connect、context、search 的默认数据源 |
| `LLM_API_KEY` | LLM API Key |
| `LLM_API_BASE` | 自定义 API 地址 |
| `LLM_MODEL` | 自定义模型（默认 `deepseek-chat`） |

领域知识文件使用 `areaId` 定位，例如 `ami/dlms` 对应
`<WIKI_HOME>/areas/ami/dlms.md`。`area write` 是完整替换，不会自动 refresh、生成
embedding 或运行内部查询 Loop；外部 Agent 可以先用 `area read` 读取，再决定如何注入。
