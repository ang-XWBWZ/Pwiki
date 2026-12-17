# Pwiki Skill: separate model, documentation and interface effects

The harness is deliberately not a Pwiki integration. A generic JSON action
bridge lets the model list available tools, inspect discovered schemas, send
its own arguments to a real MCP server, and stop with its answer. The host
does not select tools, fill arguments, undo failed model actions, inject hints
after failure, or execute a workflow on the model's behalf. There is a common
safety allowlist for the isolated synthetic fixture, not a different set of
tools for different models or conditions. All writes are limited to a
fresh disposable project. No external inference or user documents.

All conditions use Ollama's generic JSON mode (not model-specific native tool
calling), eight turns including the final answer, temperature 0, a 12,288
token context and 384 tokens per turn. Discovery is the real MCP schema for
the same seven allowed tools, shown up front. The original Skill, deployments
reference and handoff reference are included verbatim in the two Skill arms.
Malformed or unsupported actions, length/repetition stops and exhausted turns
are failures, not opportunities for the harness to repair an answer.

## Factors

| Arm | Repository Skill and relevant references | Tool / schema descriptions |
| --- | --- | --- |
| bare | absent | stripped |
| off | absent | shipped |
| skill-bare | verbatim | stripped |
| skill | verbatim | shipped |

The stripped arms still expose real tool names, field types, required fields
and the real MCP response, including its own guidance. This ablates only tool
descriptions, not all aspects of API design. Every arm uses the same model
host, common JSON transport, synthetic task, fixture state and scoring.
Models may read authentic errors and self-correct within the same action budget;
the harness does not tell them how. Project facts and task IDs are not supplied
from an out-of-band guide. The tasks and Skill are in Chinese; results are not
a general language-independent capability measure.

Lookup reads authoritative current evidence and provenance; resume reads the
correct current handoff rather than superseded material; append persists the
explicitly requested note and verifies it using a read. A correct-sounding final
answer is not enough. A fixture verifier measures tool milestones, actual
write results and final factual accuracy separately. Each arm sees disposable
synthetic copies and no previous arm's history.

## Run from the repository root

```sh
./node_modules/.bin/tsc -b mcp
node --test experiments/skill-portability/*.test.mjs
ollama pull qwen2.5:0.5b
ollama pull qwen2.5:3b
ollama pull gemma3:1b
bash experiments/skill-portability/matrix.sh /tmp/new-pwiki-skill-trials
python3 experiments/skill-portability/summarize.py /tmp/new-pwiki-skill-trials
```

Initial design: one paired observation for each of three tasks, four conditions
and three locally loaded models. A single run is only a diagnostic, not a
model-quality ranking. Assess within-model changes before comparing models;
do not aggregate across different task mixes. The Qwen comparison holds the
family constant, not every training or quantization factor; Gemma adds a
family check, not a pure scale comparison. Record the action grammar and
discovery differences as part of the treatment.
