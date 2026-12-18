#!/usr/bin/env bash
# Run the candidate's bundled Web and stdio acceptance in an offline Node container.
# The base supplies installed runtime dependencies, not the candidate application.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
base=${PWIKI_MILESTONE_BASE_IMAGE:-pwiki-mcp:milestones-base}
[[ $base =~ ^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$ ]] || { echo 'Invalid base image name' >&2; exit 2; }
docker image inspect "$base" >/dev/null 2>&1 || {
  printf 'Missing local runtime image %s. Build the base first with deploy/Dockerfile.\n' "$base" >&2
  exit 2
}
fixture=$(mktemp -d)
image="pwiki-milestones-smoke:$(basename -- "$fixture" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
cleanup() {
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT
for workspace in core mcp api webpage; do
  mkdir -- "$fixture/$workspace"
  cp -R -- "$workspace/dist" "$fixture/$workspace/"
  cp -- "$workspace/package.json" "$fixture/$workspace/"
done
mkdir -p -- "$fixture/webpage/test" "$fixture/mcp/remote"
cp -- mcp/remote/project.mjs "$fixture/mcp/remote/"
cp -- webpage/test/milestones.integration.test.mjs webpage/test/milestones-atomic.test.mjs webpage/test/milestones-boundary.test.mjs "$fixture/webpage/test/"
cat > "$fixture/Dockerfile" <<'DOCKER'
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
WORKDIR /opt/pwiki
COPY core/ core/
COPY mcp/ mcp/
COPY api/ api/
COPY webpage/ webpage/
USER node
ENTRYPOINT ["node", "--test", "webpage/test/milestones.integration.test.mjs", "webpage/test/milestones-atomic.test.mjs", "webpage/test/milestones-boundary.test.mjs"]
DOCKER
docker build --network none --pull=false --build-arg "BASE_IMAGE=$base" --tag "$image" "$fixture"
docker run --rm --network none --read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=256m "$image"
