#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
fixture=$(mktemp -d)
project="pwiki-smoke-$(basename -- "$fixture" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"

export PWIKI_UID="$(id -u)" PWIKI_GID="$(id -g)"
if [[ "$PWIKI_UID" == 0 ]]; then
    echo "Run the smoke test as a non-root user with access to Docker." >&2
    exit 2
fi
export PWIKI_HOST_PORT
PWIKI_HOST_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export PWIKI_FIXTURE_RESOURCE="https://127.0.0.1:${PWIKI_HOST_PORT}/mcp"
export PWIKI_PRIVATE_DIR="$fixture/private" PWIKI_SOURCE_DIR="$fixture/sources" PWIKI_DATA_DIR="$fixture/state"
export PWIKI_CONTAINER_EXTRA_CA=/etc/pwiki/ca.pem
mkdir -p "$PWIKI_PRIVATE_DIR" "$PWIKI_SOURCE_DIR/project" "$PWIKI_DATA_DIR"

compose() { docker compose -p "$project" -f deploy/compose.yml -f deploy/smoke/compose.override.yml "$@"; }
cleanup() {
    local status=$?
    if ((status != 0)); then compose logs --no-color || true; fi
    compose down --timeout 8 >/dev/null 2>&1 || true
    rm -rf -- "$fixture"
}
trap cleanup EXIT
cp -- deploy/smoke/issuer.mjs "$PWIKI_PRIVATE_DIR/issuer.mjs"

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=127.0.0.1' \
    -addext 'subjectAltName=IP:127.0.0.1,DNS:idp' \
    -keyout "$PWIKI_PRIVATE_DIR/smoke.key" -out "$PWIKI_PRIVATE_DIR/ca.pem" >/dev/null 2>&1
chmod 0600 "$PWIKI_PRIVATE_DIR/smoke.key"
printf '%s\n' fixture-secret > "$PWIKI_PRIVATE_DIR/introspection.secret"
printf '# Sample\n\nPrivate BlueJay fixture.\n' > "$PWIKI_SOURCE_DIR/project/sample.md"
cat > "$PWIKI_PRIVATE_DIR/server.json" <<CONFIG
{
  "resourceUrl":"$PWIKI_FIXTURE_RESOURCE",
  "tls":{"certFile":"/etc/pwiki/ca.pem","keyFile":"/etc/pwiki/smoke.key"},
  "oauth":{"issuer":"https://idp:8444","introspectionUrl":"https://idp:8444/introspect",
    "clientId":"fixture-client","clientSecretFile":"/etc/pwiki/introspection.secret"},
  "accessFile":"/etc/pwiki/access.json",
  "refreshIntervalSeconds":1,
  "projects":[{"id":"demo","sourcePath":"/srv/pwiki/sources/project","dataDir":"/srv/pwiki/state/project","allowLegacyCheckpointWrite":true}]
}
CONFIG
cat > "$PWIKI_PRIVATE_DIR/access.json" <<'GRANTS'
{"grants":[{"subject":"reader","projectId":"demo","role":"read"},{"subject":"writer","projectId":"demo","role":"write","author":"Fixture"}]}
GRANTS

node deploy/preflight.mjs
compose config -q
compose up -d --no-build
curl_mcp() { curl --silent --show-error --noproxy 127.0.0.1 --max-time 8 --cacert "$PWIKI_PRIVATE_DIR/ca.pem" "$@"; }
meta="https://127.0.0.1:${PWIKI_HOST_PORT}/.well-known/oauth-protected-resource/mcp"
ready() {
    local answer i
    for i in {1..25}; do
        if answer=$(curl_mcp --fail "$meta" 2>/dev/null) && [[ "$answer" == *"$PWIKI_FIXTURE_RESOURCE"* ]]; then return; fi
        sleep 1
    done
    return 1
}
rpc() {
    local token="$1" json="$2"
    curl_mcp --fail -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
        -H 'Accept: application/json, text/event-stream' --data "$json" "$PWIKI_FIXTURE_RESOURCE"
}
read_request='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"wiki_read_entry","arguments":{"path":"sample.md"}}}'
write_request='{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"wiki_checkpoint","arguments":{"taskId":"demo","id":"first","authorization":"user","title":"Container demo","next":"Resume from another client"}}}'
resume_request='{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"wiki_context","arguments":{"taskId":"demo"}}}'
assert_json() { node -e 'let r=JSON.parse(require("node:fs").readFileSync(0)); if (r.result?.isError || !r.result?.structuredContent || !process.argv[1]) process.exit(1); if (!JSON.stringify(r.result.structuredContent).includes(process.argv[1])) process.exit(1)' "$1"; }
request() { node -e 'console.log(JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:process.argv[1],arguments:JSON.parse(process.argv[2])}}))' "$1" "$2"; }
inspect() {
    node -e '
      const raw = JSON.parse(require("node:fs").readFileSync(0));
      const data = raw.result?.structuredContent;
      if (raw.result?.isError || !data) process.exit(1);
      const [action, value] = process.argv.slice(1);
      if (action === "reference") {
        if (!data.reference?.contentHash) process.exit(1);
        console.log(JSON.stringify(data.reference));
      } else if (action === "state") {
        if (data.checkpoint?.references?.[0]?.state !== value) process.exit(1);
      } else if (action === "find" || action === "absent") {
        if (!Array.isArray(data.passages)) process.exit(1);
        const found = data.passages.find(p => p.text?.toLowerCase().includes(value));
        if (action === "find") {
          if (!found?.citation?.path || !Number.isInteger(found.citation.startLine) ||
              !Number.isInteger(found.citation.endLine) ||
              !/^[a-f0-9]{64}$/.test(found.citation.contentHash ?? "")) process.exit(1);
          console.log(JSON.stringify(found.citation.path));
        } else if (found) process.exit(1);
      } else if (action === "contract") {
        const caps = data.capabilities;
        if (data.deployment !== "remote" || caps?.sourceSelection !== false ||
            caps?.serverAssignedAuthor !== true || caps?.fileEditing !== false ||
            caps?.readDecisions !== true || caps?.saveDecisions !== false ||
            caps?.checkpoints !== (value === "writer")) process.exit(1);
      } else process.exit(1);
    ' "$@"
}
wait_for_term() {
    local term="$1" answer i
    for i in {1..20}; do
        if answer=$(rpc fixture-reader "$(request wiki_context "{\"query\":\"$term\"}")" |
            inspect find "$term"); then
            printf '%s\n' "$answer"
            return
        fi
        sleep 1
    done
    return 1
}

ready
test "$(compose port pwiki 8443)" = "127.0.0.1:$PWIKI_HOST_PORT"
anon=$(curl_mcp -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$read_request" "$PWIKI_FIXTURE_RESOURCE")
test "$anon" = 401
rpc fixture-reader "$read_request" | assert_json BlueJay
test "$(wait_for_term bluejay)" = '"sample.md"'
rpc fixture-reader "$(request wiki_status '{}')" | inspect contract reader
rpc fixture-writer "$(request wiki_status '{}')" | inspect contract writer
if [[ -n "${PWIKI_WORKER_E2E_IMAGE:-}" ]]; then
    bash ops/smoke-worker-hook.sh "$PWIKI_WORKER_E2E_IMAGE" "$fixture" "$PWIKI_SOURCE_DIR/project"
    before_path=$(wait_for_term opalwinter)
    echo "Worker-generated Markdown became searchable without restarting the gateway."
    ref=$(rpc fixture-reader "$(request wiki_read_entry "{\"path\":$before_path}")" | inspect reference)
    checkpoint_args="{\"taskId\":\"worker-revision\",\"id\":\"first\",\"authorization\":\"user\",\"title\":\"Revision demo\",\"next\":\"Review the guide\",\"references\":[$ref]}"
    rpc fixture-writer "$(request wiki_checkpoint "$checkpoint_args")" | assert_json '"saved":true'
    handoff=$(request wiki_context '{"taskId":"worker-revision"}')
    rpc fixture-reader "$handoff" | inspect state unchanged
    bash ops/smoke-worker-hook.sh "$PWIKI_WORKER_E2E_IMAGE" "$fixture" "$PWIKI_SOURCE_DIR/project" update
    test "$(wait_for_term amberdelta)" = "$before_path"
    rpc fixture-reader "$(request wiki_context '{"query":"opalwinter"}')" | inspect absent opalwinter
    rpc fixture-reader "$handoff" | inspect state review
    echo "Updated document kept its indexed path; old text disappeared and the old checkpoint requires review."
fi
rpc fixture-writer "$write_request" | assert_json '"saved":true'
# Recreate, not merely restart, to prove the container does not own the checkpoint.
compose up -d --no-build --force-recreate --no-deps pwiki
ready
rpc fixture-reader "$resume_request" | assert_json 'Resume from another client'
compose exec -T pwiki node -e 'if (process.getuid() === 0) process.exit(1)'
compose exec -T pwiki node -e 'for (let f of ["/srv/pwiki/sources/project/read-only", "/etc/pwiki/read-only"]) { try { require("node:fs").writeFileSync(f, "fixture"); process.exit(1); } catch (error) { if (error.code !== "EROFS") process.exit(1); } }'
stat "$PWIKI_SOURCE_DIR/project/sample.md" >/dev/null
echo "Docker HTTPS smoke passed: loopback, auth, cited search, non-root and checkpoint persistence."
