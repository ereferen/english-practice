#!/usr/bin/env bash
# ペルソナ巡回の証拠画像がリポジトリを太らせすぎないための検査（Issue #330）。
# ADR は無し: 運用ルールは docs/personas/README.md に書く。
#
#   1. このブランチで「新しく追加した」画像が 1 枚 250KB を超えたらエラー
#      （履歴に積み上がると戻せないため。コミット済みの古い画像は WARN だけ）
#   2. 1 巡回（日付ディレクトリ）あたり 2 枚超は、新規追加分があればエラー
#      （既存分だけの超過は警告）。上限 250KB × 2 枚 × 月 4 巡回 = 2MB/月 を受入3の保証にする
#
# コミット済みの超過画像までエラーにしたい棚卸しでは --strict を付ける。
#
# 使い方: bash scripts/check-persona-assets.sh [--max-kb N] [--max-per-report N] [--strict] [--base REF]
#   --base は「新規」を判定する基準（既定 origin/scaffold/adr-based）。
set -euo pipefail

MAX_KB=250
MAX_PER_REPORT=2
BASE="origin/scaffold/adr-based"
STRICT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --max-kb) MAX_KB="$2"; shift 2 ;;
    --max-per-report) MAX_PER_REPORT="$2"; shift 2 ;;
    --base) BASE="$2"; shift 2 ;;
    --strict) STRICT=1; shift ;;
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

# 「新規」= 基準ブランチからこのブランチで追加されたファイル + 未追跡ファイル。
# コミット済みの超過画像は履歴から消せない（再エンコードしても blob が増えるだけ）ので、
# 赤にし続けず警告として可視化し、これから入る分だけを止める。
NEW_LIST="$(mktemp)"
trap 'rm -f "$NEW_LIST"' EXIT
if git -C "$ROOT" rev-parse --verify --quiet "$BASE" >/dev/null 2>&1; then
  git -C "$ROOT" diff --name-only --diff-filter=A "$BASE"...HEAD -- docs/personas/reports >>"$NEW_LIST" || true
else
  echo "PERSONA_ASSETS_NOTE: 基準 $BASE が見つからないため、新規判定は未追跡ファイルのみ" >&2
fi
git -C "$ROOT" ls-files --others --exclude-standard -- docs/personas/reports >>"$NEW_LIST" || true

is_new() {
  [[ -s "$NEW_LIST" ]] || return 1
  grep -Fxq "${1#"$ROOT"/}" "$NEW_LIST"
}

FAIL=0
OVERSIZE=""
LEGACY=""
LEGACY_COUNT=0
for f in "${IMAGES[@]}"; do
  bytes=$(stat -c %s "$f")
  (( bytes > MAX_KB * 1024 )) || continue
  if (( STRICT )) || is_new "$f"; then
    OVERSIZE+=$'\n'"  $(du -h "$f" | cut -f1)  ${f#"$ROOT"/}"
    FAIL=1
  else
    LEGACY_COUNT=$((LEGACY_COUNT + 1))
    LEGACY+=$'\n'"  $(du -h "$f" | cut -f1)  ${f#"$ROOT"/}"
  fi
done

if (( FAIL )); then
  echo "PERSONA_ASSETS_FAIL: 新しく追加した画像が ${MAX_KB}KB を超えています。pngquant --quality=65-80 か WebP に変換するか、要素クリップで撮り直してください:${OVERSIZE}" >&2
fi

# 日付ディレクトリ（YYYY-MM-DD）ごとの枚数。直下の shots/ evidence/ assets/ は
# 複数巡回の蓄積なので対象外（ファイル名の日付で判定できないため）。
WARN=0
for d in "$DIR"/*/; do
  name=$(basename "$d")
  [[ "$name" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || continue
  mapfile -t REPORT_IMAGES < <(find "$d" -type f \( -name '*.png' -o -name '*.jpg' -o -name '*.jpeg' -o -name '*.webp' \) | sort)
  n=${#REPORT_IMAGES[@]}
  (( n > MAX_PER_REPORT )) || continue
  has_new=0
  if (( ! STRICT )); then
    for img in "${REPORT_IMAGES[@]}"; do
      if is_new "$img"; then has_new=1; break; fi
    done
  fi
  if (( STRICT || has_new )); then
    echo "PERSONA_ASSETS_FAIL: $name に画像 $n 枚（上限は $MAX_PER_REPORT 枚/巡回。指摘の根拠になるものだけ残してください）" >&2
    FAIL=1
  else
    echo "PERSONA_ASSETS_WARN: $name に画像 $n 枚（目安は $MAX_PER_REPORT 枚まで）" >&2
    WARN=1
  fi
done

if (( LEGACY_COUNT > 0 )); then
  echo "PERSONA_ASSETS_LEGACY: コミット済みの上限超が ${LEGACY_COUNT} 枚（履歴からは消せないので警告のみ）:${LEGACY}" >&2
fi

TOTAL_KB=0
while IFS= read -r line; do TOTAL_KB=$((TOTAL_KB + line)); done < <(du -k "${IMAGES[@]}" | cut -f1)
if (( FAIL )); then
  exit 1
fi
echo "PERSONA_ASSETS_OK: ${#IMAGES[@]} 枚 / $((TOTAL_KB / 1024))MB / 上限 ${MAX_KB}KB・${MAX_PER_REPORT}枚/巡回$([[ $WARN -eq 1 ]] && echo '（警告あり）')"
