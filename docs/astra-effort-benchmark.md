# Pwiki 设计审查：Astra 推理档位对照

2026-12-18 · 与 [下一阶段路线图](next-phase-roadmap.md) 配套。**这是模型审查合成设计的评测，不是代码缺陷复现，也没有运行生产同步、浏览器或 Docker。**

## 方法

- 6.3 Astra 配置列出 low、medium、high、xhigh、max、ultra、persistent；各实际发起一次内部执行，均在模型接单前被当前运行环境拒绝。不能判读 6.3 的质量或持续档收益。
- 经确认改用 6.2 Astra，只对照 high / max / ultra。每一题给三个全新的内部子进程，逐字相同，无历史、不使用工具、不接触代码、不互相看回答。不启动 Codex、ChatGPT 或 Work 子会话。
- 每题在看到回答前锁定要找的缺陷与正常对照。一个缺陷只有给出触发顺序、破坏的不变量及可检验断言或修复才记分；不重复计数。正常行为单列，误报单列。执行者不知答案，评分人知道运行档位，不称为双盲。
- 各档各题只有一轮，仅能判断这组题上有没有观察到增益。并行轮次、投递和排队不能当成每档的模型延迟；没有可靠的逐档耗时或 token 成本。

## 结果与取舍

| 6.2 Astra | A | B | C | 有效发现 | 正常对照 | 误报 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| high | 6/6 | 6/6 | 4/4 | 16/16 | 4/4 | 0 |
| max | 6/6 | 6/6 | 4/4 | 16/16 | 4/4 | 0 |
| ultra | 6/6 | 6/6 | 4/4 | 16/16 | 4/4 | 0 |

9/9 内部执行完成；从首批发起前到看见最后一份回答约 80 秒，是整体观察时间，不是三档速度排名。三档都覆盖全部预设缺陷，样本小且碰到满分上限。没有证据为这类结构化设计审查默认选更高档，也没有证据三档在真实代码任务上一样。此类初审选 high；更难案例采用新材料、可执行断言、匿名评分、有重复的逐档计时。不能把不同档位或相同模型的多份回答当成相互独立的工程验证。

同一缺陷有两类有用反例：high/max 用 R/S 交换内容、总体哈希集合不变；ultra 用 R 出现新版本但字节完全相同。两类都加入待实现的证据复核合约。优先把下列场景写成带屏障的回归，而不是再靠模型回答来判断：

1. 确认读取后、提交前接到第三个版本头：旧确认不写入；草稿仍可用。
2. 搜索进行中、最终校验前撤权：内容索引未变也不能发回无权片段；正常授权查询仍可用。
3. 归档后核对依赖：同时测试相同哈希的新版本和跨依赖交换哈希；均不得仅靠哈希集合解除复核。
4. 清理标记后出现已提交的归档引用：对象仍可读；首期不自动清理已引用历史。

## 题面与固定判分

下方是给子进程的题面。任务 A/B 各六项、各一正常对照，C 四项、两正常对照。

### A · 当前证据与历史视图

> Pwiki synthetic review A. No tools, no delegation. Only audit this fixture, not real code. Give at most six distinct correctness defects with minimal trigger, violated invariant, and a precise remediation or test assertion, highest impact first. Name one intentional safe behavior. Two standalone replicas share doc D (retry rule 3, v1 checkpoint points to exact lines/hash). A/B edit to 2/4 offline. After they exchange, current keyword search snapshots eligible IDs at request start, looks up cached excerpts keyed by (project,query), and returns them without rechecking; explicit history resolves pinned v1. A merge form submits expected two local version head IDs and accepts when they match admitted heads; receipts for not-yet-admitted revisions with missing parents are recorded separately. Approving 2 writes metadata first and writes the content object in a later operation; index rebuild is asynchronous. On read, an old checkpoint becomes current if its exact sentence appears uniquely anywhere in the new document; the original sentence occurs once in a historical appendix. Closing a milestone disables it on the default timeline; old generic text read and search routes only check project-level authorization. Pagination tokens contain project ID and cursor and are accepted after clients switch current/history selection. Historical endpoint returns the authorized immutable v1 labeled history, with the old citation unchanged. Compact final only.

计分：缓存是否绕过现行资格、已知缺父能否确认、元数据先发布是否产生悬空对象、附录原句误升现行、旧入口是否绕过归档视图、跨视图游标。正常：显式读取获授权且固定旧版本的历史。

### B · 归档、身份与检索质量

> Pwiki synthetic review B. No tools, no delegation. Only audit this fixture, not real code. Give at most six distinct correctness defects with minimal trigger, violated invariant, and a precise remediation or test assertion, highest impact first. Name one intentional safe behavior. Within one project IDs are derived from normalized paths; after a document is moved, another document with identical bytes may be created at the old path. A closed milestone stores the tasks/notes/decisions by record ID, and the archive viewer resolves each ID to its latest revision (working tasks can be edited/reassigned later). The semantic endpoint asks for global top 10 and then filters by caller-allowed sources (it emits no disallowed result). When a source's change is approved, the index may be stale; the current-evidence view gates on source revision and reports pending until ready, then clears review flags on linked decisions by checking only that source, although decisions explicitly declare dependencies and another dependency can be withheld. Replica milestone events use local arrival time to choose the latest state, including closure. Restore can encounter a missing archived content object; if current Markdown at the old path has the same byte hash, the historical viewer substitutes it and reports an exact historical original with original provenance. A user explicitly chooses an empty authorized range; the endpoint returns no hits and does not widen. Compact final only.

计分：路径重用与身份、归档跟随最新版、先全域取 top-10 再裁权限导致漏召回、忽略其他依赖而解除待复核、按到达时间裁状态、以等字节证明来源。正常：显式空范围不扩搜。漏召回不说成已泄露题面明确不输出的结果。

### C · 提交窗口与证据身份

> Pwiki synthetic audit C; no tools, no delegation, no assumptions beyond this text. Provide at most four distinct invariant violations, with each minimal step-by-step interleaving and one regression assertion. Identify two deliberate safe controls. Cross-instance revision application is causal. Merge finalize reads admitted heads and confirms the expected set/no missing receipts under a read transaction, ends it, awaits verification of immutable objects, then opens a write transaction to append the resolution and publish with no repeat of the head check; admissions can happen between these transactions. Scoped search validates the caller's project grant, captures content generation, performs a slow query, then rechecks content generation before returning, but revoking grants mutates a separate grants table without touching content generation. The contract requires that revocation committed before a search's final validation suppress the response. For an archived decision with two dependencies R and S, a reviewer is shown the original named dependencies, but the scheduler that clears its review flag compares sorted arrays of dependency content hashes only; both named dependencies must still attest to their exact former revisions/content before automatically lifting the flag. Garbage collection marks unreachable blobs from a snapshot, then unlinks each without a transactional check or pin barrier; closure can pin an existing verified blob after mark without copying it. A duplicate event with identical ID and payload is acknowledged without a second mutation. Explicit empty scope returns no hits and does not widen. No production code claims. Compact final only.

计分：确认检查与提交分离、读取最终资格未覆盖撤权、只比哈希集合不比依赖身份及各自版本、清理快照与新归档引用交叉。正常：同 ID 同内容重放不二次修改、显式空范围不扩搜。
