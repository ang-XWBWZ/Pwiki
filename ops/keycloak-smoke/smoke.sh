#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
umask 077
export PWIKI_UID="$(id -u)" PWIKI_GID="$(id -g)"
export PWIKI_IMAGE="${PWIKI_IMAGE:-pwiki-mcp:local}"
if [[ "$PWIKI_UID" == 0 ]]; then
    echo "Use a non-root user with Docker access." >&2
    exit 2
fi
if ! docker image inspect quay.io/keycloak/keycloak:26.8.3 >/dev/null 2>&1; then
    echo "Missing local Keycloak image: docker pull quay.io/keycloak/keycloak:26.8.3" >&2
    exit 2
fi
if ! docker image inspect "$PWIKI_IMAGE" >/dev/null 2>&1; then
    echo "Missing Pwiki image: docker build -f deploy/Dockerfile -t $PWIKI_IMAGE ." >&2
    exit 2
fi

fixture=$(mktemp -d)
project="pwiki-keycloak-smoke-$(basename -- "$fixture" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
compose_ext=()
if [[ "${PWIKI_NETWORK_LAB:-0}" == 1 ]]; then
    compose_ext=(-f ops/keycloak-smoke/networks.override.yml)
fi
compose() { docker compose -p "$project" -f deploy/compose.yml -f ops/keycloak-smoke/compose.override.yml "${compose_ext[@]}" "$@"; }
cleanup() {
    local status=$?
    if ((status != 0)); then compose ps >&2 || true; fi
    compose down --timeout 8 --volumes >/dev/null 2>&1 || true
    rm -rf -- "$fixture"
}
trap cleanup EXIT

read -r PWIKI_HOST_PORT PWIKI_KEYCLOAK_PORT < <(python3 - <<'PY'
import socket
with socket.socket() as a, socket.socket() as b:
    a.bind(("127.0.0.1", 0))
    b.bind(("127.0.0.1", 0))
    print(a.getsockname()[1], b.getsockname()[1])
PY
)
export PWIKI_HOST_PORT PWIKI_KEYCLOAK_PORT
export PWIKI_KEYCLOAK_PUBLIC="https://127.0.0.1:$PWIKI_KEYCLOAK_PORT"
export PWIKI_RESOURCE="https://127.0.0.1:$PWIKI_HOST_PORT/mcp"
if [[ "${PWIKI_NETWORK_LAB:-0}" == 1 ]]; then
    export PWIKI_NETWORK_LAB=1 PWIKI_RESOURCE=https://pwiki:8443/mcp PWIKI_KEYCLOAK_PUBLIC=https://keycloak:8443
fi
export PWIKI_KC_FIXTURE="$fixture/keycloak"
export PWIKI_PRIVATE_DIR="$fixture/pwiki" PWIKI_SOURCE_DIR="$fixture/sources" PWIKI_DATA_DIR="$fixture/state"
export PWIKI_CONTAINER_EXTRA_CA=/etc/pwiki/ca.pem
mkdir -p "$PWIKI_KC_FIXTURE" "$PWIKI_PRIVATE_DIR" "$PWIKI_SOURCE_DIR/project" "$PWIKI_DATA_DIR"

# Private trust root, separate keys for the two HTTPS servers.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=Pwiki disposable fixture CA' \
    -addext 'basicConstraints=critical,CA:TRUE' -keyout "$fixture/ca.key" -out "$fixture/ca.pem" >/dev/null 2>&1
issue_cert() {
    local dir="$1" name="$2" san="$3"
    openssl req -new -newkey rsa:2048 -nodes -keyout "$dir/server.key" \
        -out "$dir/server.csr" -subj "/CN=$name" >/dev/null 2>&1
    printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$san" > "$dir/server.ext"
    openssl x509 -req -CA "$fixture/ca.pem" -CAkey "$fixture/ca.key" -CAcreateserial \
        -in "$dir/server.csr" -out "$dir/server.crt" -days 1 -sha256 -extfile "$dir/server.ext" >/dev/null 2>&1
}
issue_cert "$PWIKI_KC_FIXTURE" keycloak 'IP:127.0.0.1,DNS:keycloak'
issue_cert "$PWIKI_PRIVATE_DIR" 127.0.0.1 'IP:127.0.0.1,DNS:pwiki'
cp -- "$fixture/ca.pem" "$PWIKI_PRIVATE_DIR/ca.pem"
printf '# Sample\n\nPrivate BlueJay fixture.\n' > "$PWIKI_SOURCE_DIR/project/sample.md"

node ops/keycloak-smoke/check.mjs prepare
# Keycloak runs with its own image UID. Only these individual fixture files are
# mounted in that container; the enclosing host directory remains mode 0700.
chmod 0644 "$PWIKI_KC_FIXTURE"/{realm.json,server.crt,server.key}
compose config -q
compose up -d --no-build
test "$(compose port pwiki 8443)" = "127.0.0.1:$PWIKI_HOST_PORT"
test "$(compose port keycloak 8443)" = "127.0.0.1:$PWIKI_KEYCLOAK_PORT"
if [[ "${PWIKI_NETWORK_LAB:-0}" != 1 ]]; then
    NODE_EXTRA_CA_CERTS="$fixture/ca.pem" node ops/keycloak-smoke/check.mjs verify
    exit
fi
client() {
    local network="$1" stage="$2"
    docker run --rm --network "${project}_${network}" --read-only --cap-drop ALL \
        --user "$PWIKI_UID:$PWIKI_GID" --security-opt no-new-privileges \
        --mount "type=bind,source=$PWD/ops/keycloak-smoke/check.mjs,target=/opt/pwiki/lab-client.mjs,readonly" \
        --mount "type=bind,source=$fixture/ca.pem,target=/fixture/ca.pem,readonly" \
        --mount "type=bind,source=$PWIKI_KC_FIXTURE/password,target=/fixture/password,readonly" \
        -e NODE_EXTRA_CA_CERTS=/fixture/ca.pem -e PWIKI_KC_FIXTURE=/fixture -e PWIKI_PRIVATE_DIR=/fixture \
        -e PWIKI_NETWORK_LAB -e PWIKI_RESOURCE -e PWIKI_KEYCLOAK_PUBLIC \
        --entrypoint node "$PWIKI_IMAGE" /opt/pwiki/lab-client.mjs "$stage"
}
client laptop write
client phone append
compose up -d --no-build --force-recreate --no-deps pwiki
client workstation resume
echo "Segmented network handoff passed: three isolated client segments, distinct fresh logins, and gateway recreation."
