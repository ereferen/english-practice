#!/usr/bin/env bash
# マージ後にだけ実行する配信確認。未マージの HEAD では exit 2 で止まる。
# 使い方: bash scripts/verify-deploy.sh [--base origin/scaffold/adr-based]
# 出力の最終行 "DEPLOY_OK: ..." を Issue の完了コメントに貼る（配信の記録）。
set -euo pipefail

BASE="origin/scaffold/adr-based"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    *) echo "usage: $0 [--base <ref>]" >&2; exit 64 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SITE="http://192.168.68.52/english/"
cd "$ROOT"

HEAD_SHA=$(git rev-parse --short HEAD)
if ! git rev-parse --verify --quiet "$BASE" >/dev/null; then
  echo "DEPLOY_BLOCKED: base ref '$BASE' が見つからない（git fetch origin を先に実行）" >&2
  exit 2
fi

if ! git merge-base --is-ancestor HEAD "$BASE"; then
  echo "DEPLOY_BLOCKED: HEAD ${HEAD_SHA} は ${BASE} にマージされていない" >&2
  echo "  未マージのビルドは /english/ に配信しない。PR 前の確認は bash scripts/preview-check.sh を使う。" >&2
  exit 2
fi

if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "DEPLOY_BLOCKED: 作業ツリーに未コミットの変更がある（配信はマージ済みコミットからのみ）" >&2
  git status --short >&2
  exit 2
fi

INDEX=$(curl -sS --max-time 5 "$SITE" || true)
if [[ -z "$INDEX" ]]; then
  echo "DEPLOY_FAIL: ${SITE} が応答しない" >&2
  exit 1
fi

SERVED=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' <<<"$INDEX" | head -1 || true)
if [[ -z "$SERVED" ]]; then
  echo "DEPLOY_FAIL: 配信中の index.html に JS アセット参照が無い" >&2
  exit 1
fi

LOCAL="$ROOT/dist/${SERVED}"
if [[ ! -f "$LOCAL" ]]; then
  echo "DEPLOY_STALE: 配信中の ${SERVED} がローカル dist/ に無い（npm run build をやり直す）" >&2
  exit 1
fi

TMP_BODY="${TMPDIR:-/tmp}/served-asset.js"
ASSET_CODE=$(curl -sS --max-time 10 -o "$TMP_BODY" -w '%{http_code}' "${SITE}${SERVED}" || true)
if [[ "$ASSET_CODE" != "200" ]]; then
  echo "DEPLOY_FAIL: ${SERVED} HTTP ${ASSET_CODE}" >&2
  exit 1
fi

LOCAL_HASH=$(sha256sum "$LOCAL" | cut -d' ' -f1)
SERVED_HASH=$(sha256sum "$TMP_BODY" | cut -d' ' -f1)
if [[ "$LOCAL_HASH" != "$SERVED_HASH" ]]; then
  echo "DEPLOY_STALE: 配信中の ${SERVED} がローカル dist/ と一致しない（ビルド後に配信されていない）" >&2
  echo "  local: ${LOCAL_HASH:0:12} served: ${SERVED_HASH:0:12}" >&2
  exit 1
fi

MERGED_AT=$(git log -1 --format=%cs "$BASE")
echo "DEPLOY_OK: HTTP 200 / ${BASE}@${MERGED_AT} / ${SERVED} (sha256 ${LOCAL_HASH:0:12})"
