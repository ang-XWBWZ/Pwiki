#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
if [[ $# -lt 1 ]]; then
  echo 'Usage: bash experiments/skill-portability/matrix.sh NEW_OUTPUT_DIR [LOCAL_MODEL ...]' >&2
  exit 2
fi
umask 077
mkdir -- "$1"
out=$(cd -- "$1" && pwd -P)
shift
models=("$@")
if [[ "${#models[@]}" == 0 ]]; then models=(qwen2.5:3b qwen2.5:0.5b gemma3:1b); fi
seed=${PWIKI_PORTABILITY_SEED:-21115}
# Counterbalance arm order by task, keeping the same case/seed in each condition.
tasks=(lookup resume append)
orders=("off bare skill skill-bare" "skill-bare skill bare off" "bare off skill-bare skill")
git rev-parse HEAD > "$out/revision"
printf '%s\n' "$seed" > "$out/seed"
mkdir "$out/work"
export PWIKI_TRIAL_PARENT="$out/work"
for model in "${models[@]}"; do
  [[ "$model" =~ ^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$ ]] || { echo "Invalid local model tag: $model" >&2; exit 2; }
  tag=${model//:/_}
  for i in "${!tasks[@]}"; do
    task=${tasks[$i]}
    read -r -a arms <<< "${orders[$i]}"
    for arm in "${arms[@]}"; do
      file="$out/$tag-$task-$arm.json"
      printf '%s %s %s\n' "$model" "$task" "$arm"
      node experiments/skill-portability/run.mjs "$file" "$model" "$task" "$arm" "$seed"
    done
  done
done
