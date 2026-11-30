/**
 * Issue #324: 文法訂正カード用の語単位差分。
 *
 * 「元の発言」と「訂正後」を並べても同じ文が繰り返されるだけで、どこが直ったのか
 * 画面から読み取れなかった。ここでは空白区切りの語を LCS で比べ、追加語・削除語を
 * 取り出せるようにする（表示は呼び出し側が下線/取り消し線を当てる）。
 *
 * - 比較キーは小文字化＋前後の句読点除去。「I」と「i」、「midnight」と「midnight,」は
 *   同じ語として扱う（句読点だけの差分は学びにならない）。
 * - 表示テキストは同一語なら after 側を採る（訂正後の句読点・大文字をそのまま出す）。
 */

export type DiffKind = "same" | "add" | "remove";

export interface DiffSegment {
  kind: DiffKind;
  text: string;
}

/** 語の比較キー（小文字化・前後の句読点/記号を落とす） */
function tokenKey(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}']+/u, "")
    .replace(/[^\p{L}\p{N}']+$/u, "");
}

/** 空白区切りの語に分ける（空文字は語にならない） */
export function splitWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/** LCS の後退復元で差分セグメントを作る（隣接する同種はまとめる） */
export function diffWords(before: string, after: string): DiffSegment[] {
  const a = splitWords(before);
  const b = splitWords(after);
  if (a.length === 0)
    return b.length > 0 ? [{ kind: "add", text: b.join(" ") }] : [];
  if (b.length === 0)
    return a.length > 0 ? [{ kind: "remove", text: a.join(" ") }] : [];

  const aKeys = a.map(tokenKey);
  const bKeys = b.map(tokenKey);
  const rows = a.length + 1;
  const cols = b.length + 1;
  // lcs[i][j] = a[i..] と b[j..] の最長共通部分列の長さ
  const lcs: number[][] = Array.from({ length: rows }, () =>
    new Array<number>(cols).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] =
        aKeys[i] === bKeys[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const raw: DiffSegment[] = [];
  const push = (kind: DiffKind, token: string) => {
    const last = raw[raw.length - 1];
    if (last && last.kind === kind) last.text = `${last.text} ${token}`;
    else raw.push({ kind, text: token });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (aKeys[i] === bKeys[j]) {
      push("same", b[j]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push("remove", a[i]);
      i++;
    } else {
      push("add", b[j]);
      j++;
    }
  }
  while (i < a.length) push("remove", a[i++]);
  while (j < b.length) push("add", b[j++]);
  return raw;
}

/** 空白・大文字小文字・句読点以外に差があるか（差分の有無） */
export function hasWordChange(before: string, after: string): boolean {
  return diffWords(before, after).some((s) => s.kind !== "same");
}
