#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
export PYTHONDONTWRITEBYTECODE=1
if [[ "${PWIKI_REQUIRE_RELEASE_SMOKES:-0}" == 1 ]]; then
  : "${PWIKI_TEST_MODELS_DIR:?Local BGE test model storage is required}"
  : "${PWIKI_TEST_TESSDATA:?Local Tesseract fixtures are required}"
  : "${PWIKI_IMAGE:?Gateway image is required}"
  : "${PWIKI_WORKER_E2E_IMAGE:?Worker image is required}"
  : "${PWIKI_VECTOR_IMAGE:?Vector worker image is required}"
  : "${PWIKI_VECTOR_MODEL_DIR:?Offline vector model is required}"
  [[ "${PWIKI_VERIFY_KEYCLOAK:-0}" == 1 ]] || { echo "Set PWIKI_VERIFY_KEYCLOAK=1 for the release gate." >&2; exit 2; }
  [[ -d "$PWIKI_TEST_MODELS_DIR" && -d "$PWIKI_TEST_TESSDATA" && -d "$PWIKI_VECTOR_MODEL_DIR" ]] ||
    { echo "Release fixture directories must exist." >&2; exit 2; }
  for binary in tesseract pdftotext pdftoppm; do
    command -v "$binary" >/dev/null ||
      { echo "Release host requires $binary." >&2; exit 2; }
  done
  [[ -f "$PWIKI_TEST_TESSDATA/eng.traineddata" ]] ||
    { echo "Release OCR fixtures require eng.traineddata." >&2; exit 2; }
fi
printf '\n== Build and native regression ==\n'
./node_modules/.bin/tsc -b cli mcp
npm test -w @llangtop/pwiki-core
node --test mcp/test/*.test.mjs mcp/remote/test/*.test.mjs \
  experiments/resume/resume.test.mjs experiments/shared-domain/*.test.mjs
printf '\n== Ingest, OCR and offline worker ==\n'
for component in ingest ocr worker; do
  python3 -m unittest discover -s "$component" -p 'test_*.py'
done
if [[ -n "${PWIKI_IMAGE:-}" && -n "${PWIKI_WORKER_E2E_IMAGE:-}" ]]; then
  printf '\n== Docker end-to-end smoke ==\n'
  bash deploy/smoke.sh
else
  printf '\nDocker integration not requested: set both PWIKI_IMAGE and PWIKI_WORKER_E2E_IMAGE.\n'
fi
if [[ "${PWIKI_VERIFY_KEYCLOAK:-0}" == 1 ]]; then
  bash ops/keycloak-smoke/smoke.sh
fi
if [[ -n "${PWIKI_VECTOR_IMAGE:-}" && -n "${PWIKI_VECTOR_MODEL_DIR:-}" ]]; then
  sh worker/smoke-vector-docker.sh "$PWIKI_VECTOR_IMAGE" "$PWIKI_VECTOR_MODEL_DIR" \
    "${PWIKI_VECTOR_DIMENSION:-768}" "${PWIKI_VECTOR_MAX_TOKENS:-512}"
fi
printf '\nRevision: %s\n' "$(git rev-parse --short HEAD)"
