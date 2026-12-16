#!/bin/sh
# From the repository root: sh worker/smoke-docker.sh pwiki-worker:local
set -eu
image=${1:?pass the already built worker image}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
mkdir -m 0700 "$tmp/queue" "$tmp/storage" "$tmp/inbox" "$tmp/secrets"
printf 'Pwiki isolated Docker worker fixture\n' > "$tmp/inbox/example.txt"
operator() {
    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /tmp:rw,noexec,nosuid,size=32m --user "$(id -u):$(id -g)" \
      --mount "type=bind,source=$tmp/queue,target=/queue" \
      --mount "type=bind,source=$tmp/inbox,target=/inbox,readonly" \
      --mount "type=bind,source=$tmp/secrets,target=/secrets" \
      "$image" --queue-root /queue "$@"
}
node() {
    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /tmp:rw,noexec,nosuid,size=32m --user "$(id -u):$(id -g)" \
      --mount "type=bind,source=$tmp/queue,target=/queue" \
      --mount "type=bind,source=$tmp/storage,target=/storage" \
      --mount "type=bind,source=$tmp/secrets,target=/secrets,readonly" \
      "$image" --queue-root /queue "$@"
}
operator register --domain demo --worker node-a --credential-file /secrets/node-a > /dev/null
job=$(operator enqueue --domain demo --inbox /inbox --input example.txt \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
operator show --domain demo --job "$job" | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "queued"'
test "$(cat "$tmp/queue"/inputs/demo/*/source.txt)" = "Pwiki isolated Docker worker fixture"
node work-once --domain demo --worker node-a --credential-file /secrets/node-a --storage /storage \
  | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "done"'
operator show --domain demo --job "$job" | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "done"'
find "$tmp/storage/demo/markdown" -type f -name '*.md' -exec grep -l 'Pwiki isolated Docker worker fixture' {} + | grep -q .
node work-once --domain demo --worker node-a --credential-file /secrets/node-a --storage /storage \
  | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "idle"'
printf 'Docker worker: queued offline, native ingest, Markdown and repeat-idle all verified.\n'

if [ "${PWIKI_SMOKE_OCR:-0}" = 1 ]; then
    PYTHONPATH=ocr python3 -c 'from pathlib import Path; from bench import fixture; import sys; fixture(Path(sys.argv[1]))' "$tmp/inbox"
    ocr_job=$(operator enqueue --domain demo --inbox /inbox --input synthetic-ocr.pdf --ocr-lang eng       | python3 -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
    node work-once --domain demo --worker node-a --credential-file /secrets/node-a --storage /storage --ocr-lang eng       | python3 -c 'import json,sys; assert json.load(sys.stdin)["state"] == "done"'
    operator show --domain demo --job "$ocr_job" | python3 -c 'import json,sys; ocr=json.load(sys.stdin)["result"]["ocr"]; assert ocr["pages"] and not ocr["indexed"] and all(x["manual_review_required"] for x in ocr["pages"])'
    printf 'Docker worker: local OCR created unindexed review proposals.\n'
fi
