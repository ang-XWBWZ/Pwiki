#!/bin/sh
# From the repository root: sh worker/smoke-vector-docker.sh IMAGE LOCAL_MODEL_DIR DIMENSION [MAX_TOKENS]
set -eu
umask 077
image=${1:?pass the already built vector worker image}
model=$(cd "${2:?pass a trusted local quantized ONNX model directory}" && pwd -P)
dimension=${3:?pass the embedding dimension}
max_tokens=${4:-512}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
mkdir "$tmp/queue" "$tmp/storage" "$tmp/inbox" "$tmp/secrets" "$tmp/vector-state"
printf 'Pwiki Docker offline vector smoke\n\nA synthetic local document about caching authorized Markdown and computing embeddings offline.\n' > "$tmp/inbox/example.txt"
python3 - "$model" "$dimension" "$max_tokens" "$tmp/secrets/vector.json" <<'PY'
import hashlib
import json
from pathlib import Path
import sys
root, dim, maximum, destination = sys.argv[1:]
artifacts = ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"]
fingerprints = {}
for key in artifacts:
    path = Path(root) / key
    with path.open("rb") as stream:
        fingerprints[key] = hashlib.file_digest(stream, "sha256").hexdigest()
Path(destination).write_text(json.dumps({
    "domain": "demo", "sourcePath": "/storage/demo/markdown", "dataDir": "/vector-state",
    "modelDir": "/models", "modelId": "demo-onnx", "dimension": int(dim),
    "maxTokens": int(maximum), "artifacts": fingerprints,
}), encoding="utf-8")
PY
run() {
    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /tmp:rw,noexec,nosuid,size=64m --user "$(id -u):$(id -g)" \
      --mount "type=bind,source=$tmp/queue,target=/queue" \
      --mount "type=bind,source=$tmp/inbox,target=/inbox,readonly" \
      --mount "type=bind,source=$tmp/storage,target=/storage" \
      --mount "type=bind,source=$tmp/vector-state,target=/vector-state" \
      --mount "type=bind,source=$tmp/secrets,target=/secrets" \
      --mount "type=bind,source=$model,target=/models,readonly" \
      "$image" --queue-root /queue "$@"
}
run register --domain demo --worker vector-a --credential-file /secrets/vector-a > /dev/null
receipt() {
    run enqueue --domain demo --inbox /inbox --input example.txt --vector-config /secrets/vector.json
}
job=$(receipt | python3 -c 'import json,sys; a=json.load(sys.stdin); assert a["created"]; print(a["job_id"])')
work() {
    run work-once --domain demo --worker vector-a --credential-file /secrets/vector-a --storage /storage "$@"
}
work | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "idle"'
work --vector-config /secrets/vector.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "done"'
run show --domain demo --job "$job" | python3 -c 'import json,sys; s=json.load(sys.stdin)["result"]["vector"]; assert s["indexed"] and s["vectors"] > 0 and s["dimension"] == int(sys.argv[1]); print(json.dumps(s))' "$dimension"
receipt | python3 -c 'import json,sys; a=json.load(sys.stdin); assert not a["created"] and a["job_id"] == sys.argv[1]' "$job"
work --vector-config /secrets/vector.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "idle"'
printf 'Docker worker: local vectors generated with no network; repeat reused the job.\n'
