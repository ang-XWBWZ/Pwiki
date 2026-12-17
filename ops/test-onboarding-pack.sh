#!/usr/bin/env bash
# Run npm run build first. Installs only candidate archives into a temporary prefix.
set -euo pipefail
cd "$(dirname "$0")/.."
unset NODE_PATH
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/notes" "$tmp/prefix"
printf '# 构建手册\n\n使用 pnpm build 构建项目。\n' > "$tmp/notes/guide.md"
npm pack --workspace core --workspace cli --workspace mcp --pack-destination "$tmp" --quiet
npm install --prefix "$tmp/prefix" --no-audit --no-fund --prefer-offline "$tmp"/*.tgz
modules="$tmp/prefix/node_modules"
node --input-type=module - "$modules" <<'JS'
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const modules = process.argv[2];
const core = join(modules, "@llangtop/pwiki-core/package.json");
const manifest = JSON.parse(readFileSync(core, "utf8"));
assert.equal(manifest.peerDependenciesMeta["@huggingface/transformers"].optional, true);
for (const heavy of ["@huggingface/transformers", "sharp", "onnxruntime-node", "onnxruntime-web"]) {
  assert(!existsSync(join(modules, heavy)), heavy + " was installed by default");
  assert.throws(() => createRequire(core).resolve(heavy), { code: "MODULE_NOT_FOUND" });
}
JS
export WIKI_HOME="$tmp/home"
cli="$modules/@llangtop/pwiki-cli/dist/index.js"
node "$cli" start "$tmp/notes" --query '构建' | tee "$tmp/first"
grep -q 'guide.md#L' "$tmp/first"
node "$cli" connect "$tmp/notes" --query 'pnpm build' --write "$tmp/client.json" > "$tmp/preview.json"
cmp "$tmp/preview.json" "$tmp/client.json"
if node "$cli" setup > "$tmp/setup-out" 2> "$tmp/setup-err"; then
  echo 'setup unexpectedly succeeded without the optional runtime' >&2
  exit 1
fi
grep -q 'optional semantic runtime' "$tmp/setup-err"
! grep -q 'Downloading model' "$tmp/setup-out"
echo "Candidate archives: keyword search and MCP citation verified without model runtime"
