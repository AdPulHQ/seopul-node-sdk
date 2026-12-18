#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${REPO_ROOT}/release"

EXPECTED_VERSION=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      EXPECTED_VERSION="${2#v}"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

VERSION_FILE="$(tr -d '[:space:]' < "${REPO_ROOT}/VERSION")"
PKG_VERSION="$(node -e "console.log(JSON.parse(require('fs').readFileSync('${REPO_ROOT}/package.json', 'utf8')).version)")"
SRC_VERSION="$(grep -E "export const VERSION = '[^']+'" "${REPO_ROOT}/src/config.ts" | sed -E "s/.*'([^']+)'.*/\1/")"

if [[ -z "${VERSION_FILE}" || "${VERSION_FILE}" != "${PKG_VERSION}" || "${VERSION_FILE}" != "${SRC_VERSION}" ]]; then
  echo "ERROR: Version mismatch detected" >&2
  echo "  VERSION file:  ${VERSION_FILE}" >&2
  echo "  package.json:  ${PKG_VERSION}" >&2
  echo "  src/config.ts: ${SRC_VERSION}" >&2
  exit 1
fi

if [[ -n "${EXPECTED_VERSION}" && "${EXPECTED_VERSION}" != "${VERSION_FILE}" ]]; then
  echo "ERROR: Requested version '${EXPECTED_VERSION}' does not match VERSION '${VERSION_FILE}'" >&2
  exit 1
fi

(cd "${REPO_ROOT}" && npm run build)

mkdir -p "${OUT_DIR}"
rm -f "${OUT_DIR}"/seopul-node-sdk-*.zip "${OUT_DIR}/SHA256SUMS.txt"

ZIP_NAME="seopul-node-sdk-v${VERSION_FILE}.zip"
LATEST_NAME="seopul-node-sdk-latest.zip"
ZIP_PATH="${OUT_DIR}/${ZIP_NAME}"
LATEST_PATH="${OUT_DIR}/${LATEST_NAME}"

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT

BUNDLE_ROOT="${STAGE_DIR}/seopul-node-sdk"
mkdir -p "${BUNDLE_ROOT}"

cp -R "${REPO_ROOT}/dist" "${BUNDLE_ROOT}/dist"
cp "${REPO_ROOT}/package.json" "${BUNDLE_ROOT}/package.json"
cp "${REPO_ROOT}/README.md" "${BUNDLE_ROOT}/README.md"
cp "${REPO_ROOT}/LICENSE" "${BUNDLE_ROOT}/LICENSE"
cp "${REPO_ROOT}/VERSION" "${BUNDLE_ROOT}/VERSION"

find "${BUNDLE_ROOT}" -name '.DS_Store' -delete

(cd "${STAGE_DIR}" && zip -qr "${ZIP_PATH}" "seopul-node-sdk")
cp -f "${ZIP_PATH}" "${LATEST_PATH}"

(
  cd "${OUT_DIR}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${ZIP_NAME}" "${LATEST_NAME}" > SHA256SUMS.txt
  else
    shasum -a 256 "${ZIP_NAME}" "${LATEST_NAME}" > SHA256SUMS.txt
  fi
)

cat "${OUT_DIR}/SHA256SUMS.txt"
