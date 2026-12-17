#!/usr/bin/env bash
# Called by deploy/smoke.sh only in its synthetic fixture.
set -euo pipefail
image=${1:?worker image}
root=${2:?fixture root}
source=${3:?fixture project source}
phase=${4:-initial}
[[ -d "$source" && "$source" == "$root/"* ]]

operator() {
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --user "$(id -u):$(id -g)" \
    --mount "type=bind,source=$root/worker-queue,target=/queue" \
    --mount "type=bind,source=$root/worker-secrets,target=/secrets" \
    --mount "type=bind,source=$root/worker-inbox,target=/inbox,readonly" \
    "$image" --queue-root /queue "$@"
}
worker() {
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --tmpfs /tmp:rw,noexec,nosuid,size=128m --user "$(id -u):$(id -g)" \
    --mount "type=bind,source=$root/worker-queue,target=/queue" \
    --mount "type=bind,source=$root/worker-secrets,target=/secrets,readonly" \
    --mount "type=bind,source=$root/worker-storage,target=/storage" \
    --mount "type=bind,source=$source,target=/storage/demo/markdown" \
    "$image" --queue-root /queue work-once --domain demo --worker docker-test \
        --credential-file /secrets/worker.token --storage /storage "$@"
}
if [[ "$phase" == update ]]; then
  printf '%s\n' 'Amberdelta replaces the original revision for this same document.' > "$root/worker-inbox/pipeline.txt"
  operator enqueue --domain demo --inbox /inbox --input pipeline.txt >/dev/null
  worker | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"]=="done"'
  exit
fi
[[ "$phase" == initial ]]
mkdir -m 0700 "$root/worker-queue" "$root/worker-storage" "$root/worker-secrets" "$root/worker-inbox"
mkdir -m 0700 "$root/worker-storage/demo"
printf '%s\n' 'Opalwinter is available to the connected reader after an offline worker runs.' > "$root/worker-inbox/pipeline.txt"
PYTHONDONTWRITEBYTECODE=1 python3 - "$root/worker-inbox" <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, 'ocr')
from bench import fixture
source = fixture(Path(sys.argv[1]))
assert source.is_file()
PY
operator register --domain demo --worker docker-test --credential-file /secrets/worker.token >/dev/null
job=$(operator enqueue --domain demo --inbox /inbox --input pipeline.txt | python3 -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
operator show --domain demo --job "$job" | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"]=="queued"'
worker | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"]=="done"'
scan=$(operator enqueue --domain demo --inbox /inbox --input synthetic-ocr.pdf --ocr-lang eng | python3 -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
worker --ocr-lang eng | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"]=="done"'
operator show --domain demo --job "$scan" | python3 -c 'import json,sys; r=json.load(sys.stdin)["result"]["ocr"]; assert r["state"]=="review_required" and len(r["pages"]) and r["indexed"] is False'
find "$source" -name '*.md' -exec grep -li opalwinter {} + | grep -q .
printf '%s\n' 'Docker offline ingest and OCR review sidecars passed; waiting for live HTTPS indexing.'
