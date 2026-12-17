#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ $# != 1 || "$1" != --publish ]]; then
  echo "Usage: bash publish.sh --publish (publishes all five workspaces to npm)" >&2
  exit 2
fi
npm run build
for workspace in core api cli mcp webpage; do
  npm publish -w "$workspace" --access public --registry=https://registry.npmjs.org/
done
