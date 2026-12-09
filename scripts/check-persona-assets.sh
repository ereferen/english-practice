#!/usr/bin/env bash
# ペルソナ巡回の証拠画像がリポジトリを太らせすぎないための検査（Issue #330）。
# ADR は無し: 運用ルールは docs/personas/README.md に書く。
#
#   1. 1 枚 300KB 超の画像はエラー（履歴に積み上がると戻せないため）
#   2. 1 巡回（日付ディレクトリ）あたり 5 枚超は警告（指摘の根拠になるものだけ残す）
#
# 使い方: bash scripts/check-persona-assets.sh [--max-kb N] [--max-per-report N]
set -euo pipefail

MAX_KB=300
MAX_PER_REPORT=5
while [[ $# -gt 0 ]]; do
  case "$1" in
    --max-kb) MAX_KB="$2"; shift 2 ;;
    --max-per-report) MAX_PER_REPORT="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/docs/personas/reports"
[[ -d "$DIR" ]] || { echo "PERSONA_ASSETS_FAIL: $DIR が無い" >&2; exit 2; }

mapfile -t IMAGES < <(find "$DIR" -type f \( -name '*.png' -o -name '*.jpg' -o -name '*.jpeg' -o -name '*.webp' \) | sort)
if [[ ${#IMAGES[@]} -eq 0 ]]; then
  echo "PERSONA_ASSETS_OK: 画像なし"
  exit 0
fi

FAIL=0
OVERSIZE=""
for f in "${IMAGES[@]}"; do
  bytes=$(stat -c %s "$f")
  if (( bytes > MAX_KB * 1024 )); then
    OVERSIZE+=$'\n'"  $(du -h "$f" | cut -f1)  ${f#"$ROOT"/}"
    FAIL=1
  fi
done

if (( FAIL )); then
  echo "PERSONA_ASSETS_FAIL: ${MAX_KB}KB を超える画像があります。pngquant --quality=65-80 か WebP に変換してください:${OVERSIZE}" >&2
fi

# 日付ディレクトリ（YYYY-MM-DD）ごとの枚数。直下の shots/ evidence/ assets/ は
# 複数巡回の蓄積なので対象外（ファイル名の日付で判定できないため）。
WARN=0
for d in "$DIR"/*/; do
  name=$(basename "$d")
  [[ "$name" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || continue
  n=$(find "$d" -type f \( -name '*.png' -o -name '*.jpg' -o -name '*.jpeg' -o -name '*.webp' \) | wc -l)
  if (( n > MAX_PER_REPORT )); then
    echo "PERSONA_ASSETS_WARN: $name に画像 $n 枚（目安は $MAX_PER_REPORT 枚まで）" >&2
    WARN=1
  fi
done

TOTAL_KB=0
while IFS= read -r line; do TOTAL_KB=$((TOTAL_KB + line)); done < <(du -k "${IMAGES[@]}" | cut -f1)
if (( FAIL )); then
  exit 1
fi
echo "PERSONA_ASSETS_OK: ${#IMAGES[@]} 枚 / $((TOTAL_KB / 1024))MB / 上限 ${MAX_KB}KB・${MAX_PER_REPORT}枚/巡回$([[ $WARN -eq 1 ]] && echo '（警告あり）')"
