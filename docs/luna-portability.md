# Luna：短 Skill 对照

`gpt-6-luna` 启动时明确拒绝 `reasoning_effort: none`。实际六次内部执行均使用
支持的最低档 `low`，不能称为零思考。本轮没有使用 ChatGPT、Work 或 Codex 子会话。

沿用 Pwiki 合成的查证、接续、授权写入并回读任务、同一 seed 和原来的逐步判分器。
每格重新建立独立的临时项目，业务内容和任务相同，源 ID 因隔离路径而不同。
两组共用 MCP 公布的七个工具及架构：一组只看工具说明，另一组附同一短 Skill。
每轮模型自行从隔离接口取任务和 schema、提交调用或最终答复；最多八次提交，
没有填参数、选择工具、隐藏失败或让外部程序自动读写来替代模型工作。
最终评分重新接入 MCP 核对是否实际持久化、是否有模型在写入后回读。

Luna 通过内部 Agent 的通用宿主调用本机实验桥。前轮是 Ollama 单轮生成接口加 JSON 解码，
两套宿主不同，不能把差异全归因于模型；本轮有无 Skill 才是同宿主对照。
每个条件每项仅一次，不能当成总体成功率。

## 复现

构建 MCP 后运行 `node experiments/skill-portability/luna-bridge.mjs NEW_DIR 21115`。
启动器输出仅可在本机通过 Unix socket 使用的路径。
新内部 Luna 子进程应无历史，分别 GET `/off-lookup`、`/short-lookup`、
`/off-resume`、`/short-resume`、`/off-append`、`/short-append`，并 POST 一条
`{"name":"工具名","arguments":{}}` 或 `{"final":"答案"}`。
只允许通过分配的接口操作，不提供其他读写入口。完成后断开并保存评分 JSON。

## 实测

| 条件 | 查证 | 接续最新纪要 | 授权写入并回读 | 总计 |
| --- | --- | --- | --- | ---: |
| 仅工具说明 | 通过 | 通过 | 动作格式不合法，未提交 MCP | 2/3 |
| 工具说明 + 短 Skill | 通过 | 通过 | 真实回执、模型回读、独立进程验证持久化均通过 | 3/3 |

短 Skill 两项只读任务分别用了 3 次 MCP 调用，对照各 4 次。短 Skill 写入试验不是一次就成，
中途有一次写调用被拒绝，模型自行修正。唯一成功写入的试验只持久化一条，不重复写入。
结果足以证明这套接入在一次低推理档 Luna 样本中能跑通，不足以证明 Skill 稳定带来 1/3 增益。
[六份结果](../experiments/skill-portability/luna-results/)。
