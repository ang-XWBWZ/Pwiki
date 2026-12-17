#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image=${1:-pwiki-worker:dot-review-20261217}
umask 077
fixture=$(mktemp -d)
net="pwiki-compute-$(basename "$fixture" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
node="$net-broker"
cleanup() {
  docker rm -f "$node" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -rf "$fixture"
}
trap cleanup EXIT
mkdir -p "$fixture/broker"/{originals,published}
printf '# 设备验收\n\n现场复核记录：页码 7。\n' >"$fixture/broker/originals/guide.txt"
openssl rand -hex 32 >"$fixture/token"
docker network create --internal "$net" >/dev/null
base=(--network "$net" --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" --mount "type=bind,source=$PWD/lab.py,target=/lab.py,readonly" --mount "type=bind,source=$fixture/token,target=/fixture-token,readonly" --entrypoint python3)
start() {
  docker run -d --name "$node" --network-alias broker "${base[@]}" --mount "type=bind,source=$fixture/broker,target=/broker" "$image" /lab.py broker >/dev/null
  for i in {1..12}; do
    [[ -f "$fixture/broker/queue.sqlite" ]] && sleep .25 && return
    sleep .25
  done
  return 1
}
run() { docker run --rm "${base[@]}" "$image" /lab.py "$1"; }
start
[[ ! -e "$fixture/broker/published/guide.md" ]]
[[ "$(run abandon)" == leased ]]
docker rm -f "$node" >/dev/null
start
sleep 5
out=$(run complete)
actual=$(sha256sum "$fixture/broker/published/guide.md" | cut -d' ' -f1)
[[ "$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["sha256"])' "$out")" == "$actual" ]]
grep -F '现场复核记录：页码 7。' "$fixture/broker/published/guide.md" >/dev/null
[[ "$(run complete)" == done ]]
docker rm -f "$node" >/dev/null
start
[[ "$(run complete)" == done ]]
[[ "$(sha256sum "$fixture/broker/published/guide.md" | cut -d' ' -f1)" == "$actual" ]]
printf 'Docker fixture passed: offline queue, abandoned lease, broker restarts, native ingest, idempotent completion, SHA-256 %s\n' "$actual"
