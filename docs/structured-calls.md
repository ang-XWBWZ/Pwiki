# Pwiki 短 Skill：结构化工具调用对照

保持短 Skill、工具说明、任务、模型、生成设置、轮次和判分不变，只替换 Ollama 的输出格式：

1. `short`：普通 JSON。
2. `short-envelope`：只能选已公布的工具，或者输出最终回答。调用参数仍开放。
3. `short-typed`：调用参数的字段、类型、必填项和枚举由实际 MCP schema 生成。
   业务校验仍由 MCP 服务负责，不猜测项目、不补参数、不替模型重试。

三项任务依次是查证、接续最新纪要、授权保存后回读。
完整成功仍需实际证据与结果；只生成形式正确的 JSON、只调用成功、或只说「已保存」都不算。
同一临时来源路径对齐每组；0.5B 和 3B 的普通 JSON 沿用上轮同哈希基线，
Gemma 的普通 JSON 同轮补测。这是解码实验，不是原生函数调用，也没有更改生产端。

## 复现

在已构建本地 MCP、Ollama 已加载合成测试使用的模型后，用新目录保存结果。
同一模型的每条命令使用同一个空父目录，禁止多个试验共用同一个正在运行的目录。

```sh
mkdir -p /tmp/pwiki-replay-state /tmp/pwiki-replay-results
for model in qwen2.5:0.5b qwen2.5:3b gemma3:1b; do
  for task in lookup resume append; do
    for arm in short short-envelope short-typed; do
      PWIKI_TRIAL_PARENT=/tmp/pwiki-replay-state node experiments/skill-portability/run.mjs \
        "/tmp/pwiki-replay-results/${model//:/_}-$task-$arm.json" "$model" "$task" "$arm" 21115
    done
  done
done
python3 experiments/skill-portability/compare-structured.py /tmp/pwiki-replay-results
```

## 结果

27 个试验格：本轮新跑 21 次，复用并核验 6 次同设置基线。

| 格式 | 至少有一次调用被 MCP 接受 | 完整任务 |
| --- | ---: | ---: |
| 普通 JSON | 0/9 | 0/9 |
| 限调用外形 | 0/9 | 0/9 |
| 限每个工具的参数结构 | 1/9 | 0/9 |

唯一被接受的试验是 Gemma 1B 查证：模型连发八次空参数 `wiki_context`，
看到文件线索但没读到批次号，也没作答。Qwen 0.5B 把「北斗」当成项目 ID；
限制参数类型无法修正这个选择。Qwen 3B 在三组都直接回答，没发出工具调用。

保留短 Skill，不把这类解码约束当成接入修复。下一轮可独立测试两个宿主动作：
绑定用户已选定的项目、要求取证后才能报查证完成（无法取证就明确停下）。
不允许跳过写入授权或放松服务端校验。

[逐任务汇总](../experiments/skill-portability/structured-summary.txt) ·
[新运行原始记录](../experiments/skill-portability/structured-results/) ·
[复用基线](../experiments/skill-portability/short-results/)。
