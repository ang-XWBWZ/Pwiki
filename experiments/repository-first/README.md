# Pwiki 仓库入口最小原型

> 本文记录实验基线，不是当前使用说明。已经交付的本地入口与整理能力、适用范围见[仓库正文指南](../../docs/repository-content.md)；实验结果不等于模型已在真实项目中完成了多步整理。
已运行的本地适配器 + 精确接入清单｜2026-12-21｜不含实际笔记，不修改安装、服务或生产仓库

## 复跑

在已有依赖、构建完成的 Pwiki checkout（Node 24、POSIX、已装 SDK / unified / remark-parse）上：
```sh
PWIKI_CHECKOUT=/path/to/Pwiki node acceptance.mjs
```
可用 PWIKI_MCP_JS 指定要试验的构建产物，默认 checkout 下 mcp/dist/index.js。只读依赖与该产物；合成 Markdown、WIKI_HOME、缓存与输出均是临时目录。不下载模型、不连接现有服务。stdio-pipe.sh 只将 SDK 标准输入输出桥接为管道，不改消息。result.json 是一次真实运行的逐项结果。报告是 **13 个验收场景**，不是 13 个模型、不是用户研究，也不是多文件事务证明。归档结果来自基线 MCP 构建产物；包含公开合成夹具，不使用真实用户库。另可运行 `node navigation.test.mjs`（两个合成链接导航测试）与 `python verify_results.py`（离线核验 96 条合成路由提示和得分）。

## 可实施的最小切口

**一句默认提示**：“查证读原文，接手看里程碑；获准整理，先补已有正文，让人从项目入口找得到。只查不写。”

**注册范围有两层**：source 注册一个仓库，不按子项目重复建索引。宿主为每个 source 注册零或多个 project，条目仅含 {id,root,entry}；root 和 entry 都是 source 相对路径，entry 可以叫「从这里开始.md」，不依赖 README。登记映射与写正文是不同授权。以 root 作为仓库内目录范围，不当作检索 source。嵌套项目按最具体的声明归属，重复 ID 或根拒绝；无意图只列可见项目摘要，不枚举或预读项目正文。不把仓库名当项目名。源级索引覆盖整仓库，不能把本设计冒充同一来源内部的安全隔离。

**用户路径**（不是每次强制调用全部接口）：
- 已知 source 和项目：直接从所选入口开始。未知才 wiki_status；仓库尚未注册且用户已选择它时才 wiki_load。已有的 source 复用，入口选择不触发扫描、模型下载或登记子目录。查询遵守 pathPrefix；若选择的父根含独立子项目，生产查询须先过滤获准的实际归属，再生成摘要/正文，不能只把原有 pathPrefix 当授权。历史里程碑保持显式加载。
- 更新已存在的正文：确定 target、入口或入口已链接的 hub；wiki_read_entry 拿当前 Markdown 和 revision。宿主把明确授权绑定 source、project、正文、导航、预期版本和变更内容，不允许 Agent 自己用一个 approved=true 获权。只查走原先的读取 API，不调用 publish。未授权的整理预览不写。
- 已授权且有差异才依次 wiki_modify_entry 正文、导航，各传该文件的 previousRevision。以实际 Markdown 链接或引用式相对链接认定可达，正文已是目标、不缺链接均不写。保持原导航、不动其他目录或未经许可的公共库。最后重读正文、入口、导航，生成当时的 revisions 回执；后续变化需要复核，不承诺三个文件的线性一致快照。
- 初始可达仅支持明确入口直达或经**指定的一篇主题**两跳，不假装能还原任意导航图。需要新建、导航包含原型无法验证的语法、旧正文过期、入口未绑定等均返回预览/复核，不帮用户“猜一个文件名”。挂里程碑不是发布正文的必要步骤；只有另有对应授权且需要跟踪时，才用 wiki_milestone_write 保存依据，且不得把进展升级为事实。
- 导航竞争回执 navigation_pending：原文已写但尚不保证可从入口到达，重放不会重复写；需要评审新目录，不能用旧授权盖住同事最新修改。对已有手写页面只给最小相对链接更改；开放代码围栏等导致追加的“链接”实际不可点击时，在写正文前止步。
- 发布强制边界不靠措辞。本原型是一个受信宿主调用现有本地 MCP 的演示；直接绕过宿主去调用原版 wiki_modify_entry 不会得到这个新边界。第三方不受信调用方需在暴露读/写能力的宿主或服务器统一执法，未完成前不可宣传为全局 ACL。

## 当时建议的合并点（原型设计记录，不是当前产品能力清单）

| 文件 / 函数 | 最小变更 |
|---|---|
| mcp/src/index.ts：SERVER_INSTRUCTIONS，wiki_status、wiki_load、wiki_context 的工具说明及返回 | 服务入口换上方简句，同时保留现有查证/授权边界；明确 source 指仓库。仅本地对已有 wiki_status 增加可选 discoverProjects，用宿主已授权的注册表返回 project id、root、entry；原用法不变。wiki_load 使用原接口，仅在用户选定的仓库未注册时调用；成功返回 sourceId，**不**给所有子项目调 load，不隐式推断入口、更不赋写权。 |
| core/src/lib/project-context.ts：ContextOptions、ProjectContext、assembleContext；mcp/src/agent.ts：contextNext、readiness | 新增可选 projectKey（缺省保存旧接口）；仅在明确选择时返回受信入口，未声明时返回 unbound，异常返回 unknown_project 或 choose_project；绝不 fallback 到全源。现有 taskId 路径不做人为猜配，未有项目级事实绑定时不得宣称旧任务已隔离。新路由在渲染前过滤另行登记的子项目，限制传回的正文和决策。只有需要才继续 wiki_read_entry。 |
| 新增 core/src/lib/repository-navigation.ts | 把 prototype.mjs 的 select、链接解析和预检改成 TS，接入现有 source-shard 的路径/真实文件边界验证、受控主机映射读取、核心权限与锁，不以 Markdown 里的指令配置授权。普通小库可只声明一个根；大库可以多入口。未声明条目可用旧有只读搜索，不隐式登记。 |
| mcp/src/index.ts：已有 wiki_read_entry / wiki_modify_entry / wiki_create_entry 包装；本地 Web 的写入口 | 第一阶段不扩工具列表：供受信编辑端按本原型依序调用；不要把仅有提示文案的调用宣布为授权验证。若启用 enforce，所有外部写入口必须检查同一受信范围；默认不改远程 allowlist。在创建新页尚未作好前保持 needs_create_preview。第二阶段可支持明确批准名称的创建：先走 wiki_create_entry；ALREADY_EXISTS 必须重新读和评审，不能仅凭标题或同样文本断定为自己的重试；再登记导航并回读。 |
| skills/pwiki/SKILL.md 与 skills/pwiki/agents/openai.yaml | 描述“查项目原文、接手未完工作、把已验证的结果整理进仓库”。首屏用一句默认提示和“入口能到达有依据的正文”，长例子在按需引用中。不给 Skill 权限，不覆盖用户修改过的 Skill。 |
| mcp/test/repository-navigation.test.mjs（新增） | 把 acceptance.mjs 的合成仓库搬入现有 stdio 测试框架；再测 symlink/真实路径、源卸载重载、多个客户端编辑、未授权客户端尝试直接跳过宿主、中文/混合导航语法、新建中断回放等生产门槛。 |

代码/实际产物边界：本原型只交付“多个项目选择 + 已有正文更新和导航”闭环，不含新建或里程碑写入，也不实现全局权限控管、远程同步、Graph/RAG 重新设计、完整 Obsidian 导航或任意文件系统写者原子隔离。所有 13 项验收在合成库下运行，无用户笔记参与。
