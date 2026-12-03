#!/usr/bin/env bash
# 未マージのコードをローカルで確認するためのスクリプト。
# dist/ は nginx が /english/ に配信しているため絶対に触らず、dist-preview/ にビルドして
# vite preview で HTTP 応答を確認する。使い方: bash scripts/preview-check.sh [port]
set -euo pipefail

PORT="${1:-4173}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="dist-preview"
LOG="${TMPDIR:-/tmp}/preview-check-${PORT}.log"
SERVER_PID=""

cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "$ROOT/$OUT"
}
trap cleanup EXIT

cd "$ROOT"

echo "== typecheck =="
npx tsc

echo "== build -> $OUT (dist/ は再生成しない) =="
npx vite build --outDir "$OUT" --emptyOutDir

npx vite preview --outDir "$OUT" --host 127.0.0.1 --port "$PORT" --strictPort >"$LOG" 2>&1 &
SERVER_PID=$!

CODE=""
for _ in $(seq 1 40); do
  sleep 0.5
  CODE=$(curl -s -o "${TMPDIR:-/tmp}/preview-index.html" -w '%{http_code}' \
    "http://127.0.0.1:${PORT}/english/" || true)
  [[ "$CODE" == "200" ]] && break
done

if [[ "$CODE" != "200" ]]; then
  echo "PREVIEW_FAIL: index HTTP ${CODE:-none} (log: $LOG)" >&2
  tail -20 "$LOG" >&2 || true
  exit 1
fi

if ! grep -q '<div id="root"' "${TMPDIR:-/tmp}/preview-index.html"; then
  echo "PREVIEW_FAIL: index.html に #root が無い" >&2
  exit 1
fi

ASSET=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' "${TMPDIR:-/tmp}/preview-index.html" | head -1 || true)
if [[ -z "$ASSET" ]]; then
  echo "PREVIEW_FAIL: index.html に JS アセット参照が無い" >&2
  exit 1
fi

ASSET_CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/english/${ASSET}" || true)
if [[ "$ASSET_CODE" != "200" ]]; then
  echo "PREVIEW_FAIL: ${ASSET} HTTP ${ASSET_CODE}" >&2
  exit 1
fi

echo "PREVIEW_OK: index 200 / ${ASSET} 200 (dist/ は未変更)"
