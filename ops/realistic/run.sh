#!/usr/bin/env bash
# Re-run the complete private-fixture lab; never deploys or touches an existing domain.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
usage() { echo "Usage: bash ops/realistic/run.sh NEW_RESULTS_DIRECTORY"; }
if [[ "${1:-}" == --help ]]; then usage; exit; fi
if [[ $# != 1 ]]; then usage >&2; exit 2; fi
: "${PWIKI_TEST_MODELS_DIR:?Set local BGE test storage}"
: "${PWIKI_TEST_TESSDATA:?Set local Tesseract fixture storage}"
: "${PWIKI_IMAGE:?Set prebuilt gateway image from this checkout}"
: "${PWIKI_WORKER_E2E_IMAGE:?Set prebuilt worker image from this checkout}"
: "${PWIKI_VECTOR_IMAGE:?Set prebuilt vector worker image from this checkout}"
: "${PWIKI_VECTOR_MODEL_DIR:?Set local offline BGE model path}"
: "${PWIKI_CHINESE_PYTHONPATH:?Set directory containing Pillow and ReportLab}"
: "${PWIKI_PADDLE_ROOT:?Set local PaddleOCR-VL experiment runtime and models}"
chinese_python=${PWIKI_CHINESE_PYTHON:-python3}
for dependency in docker node npm python3 ollama openssl; do command -v "$dependency" >/dev/null; done
for directory in "$PWIKI_TEST_MODELS_DIR" "$PWIKI_TEST_TESSDATA" "$PWIKI_VECTOR_MODEL_DIR" "$PWIKI_PADDLE_ROOT"; do
  [[ -d "$directory" ]] || { echo "A required local fixture directory is missing: $directory" >&2; exit 2; }
done
PYTHONPATH="$PWIKI_CHINESE_PYTHONPATH" "$chinese_python" -c 'from PIL import Image; from reportlab.pdfgen import canvas'
ollama list | awk '$1 == "qwen2.5:3b" { found=1 } END { exit !found }'
for image in "$PWIKI_IMAGE" "$PWIKI_WORKER_E2E_IMAGE" "$PWIKI_VECTOR_IMAGE" quay.io/keycloak/keycloak:26.8.3; do
  docker image inspect "$image" >/dev/null
done
for driver in ops/verify-roadmap.sh experiments/realistic-chinese/run.py \
  experiments/remote-worker/smoke.sh experiments/perspectives/stage2/stage2.py; do
  [[ -f "$driver" ]] || { echo "Missing lab driver: $driver" >&2; exit 2; }
done
umask 077
mkdir -- "$1"
output=$(cd -- "$1" && pwd -P)
export PYTHONDONTWRITEBYTECODE=1
run() {
  local name=$1
  shift
  printf '\n== %s ==\n' "$name"
  "$@" 2>&1 | tee "$output/$name.log"
}
git rev-parse HEAD > "$output/git-revision"
run roadmap env PWIKI_REQUIRE_RELEASE_SMOKES=1 PWIKI_VERIFY_KEYCLOAK=1 PWIKI_NETWORK_LAB=0 bash ops/verify-roadmap.sh
run segmented-handoff env PWIKI_NETWORK_LAB=1 bash ops/keycloak-smoke/smoke.sh
run legacy-migration python3 -m unittest discover -s ops/realistic/migration -v
run cross-node-compute bash experiments/remote-worker/smoke.sh "$PWIKI_WORKER_E2E_IMAGE"
run chinese-documents env PYTHONPATH="$PWIKI_CHINESE_PYTHONPATH" "$chinese_python" experiments/realistic-chinese/run.py \
  "$output/chinese" --paddle-root "$PWIKI_PADDLE_ROOT" \
  --worker-image "$PWIKI_WORKER_E2E_IMAGE" --mcp-image "$PWIKI_IMAGE"
run perspective-lifecycle python3 -m unittest discover -s experiments/perspective-lifecycle -p 'test_*.py' -v
run perspective-eval-unit bash -c 'cd experiments/perspectives/stage2 && python3 -m unittest test_stage2.py'
run perspective-eval python3 experiments/perspectives/stage2/stage2.py "$output/perspective-stage2.json"
printf '\nAll lab drivers ran. Read the results for individual experiment gates. Logs: %s\n' "$output"
