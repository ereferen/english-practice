/**
 * Issue #178: 自分の単語デッキを手動で作る（会話が使えない間の逃げ道）。
 *
 * 会話抽出（conversationExtract.ts）と同じ保存経路（deckSchema 検証 →
 * storage.saveUserDeck）を使うが、ソースは source:"manual" とし、
 * 会話デッキとは別のデッキにまとめる（用途が違うため混ぜない）。
 *
 * - parseManualWords(): 貼り付けたテキストを行単位で解釈（純関数）
 * - buildManualDeck() / mergeIntoManualDeck(): Deck を組み立てる（純関数）
 */

import type { Deck, Word } from "../content/schema";
import { MEANING_UNSET, hasRealMeaning } from "../content/schema";
import { partOfSpeechFromInput } from "./partOfSpeech";
import {
  CONVERSATION_DECK_ID,
  normalizeTermKey,
  termToWordId,
} from "./conversationExtract";

export const MANUAL_DECK_ID = "manual-words";

/**
 * Issue #289: 会話抽出と同じく、追加のたびに日付でタイトルが変わると
 * 「デッキが増えた」ように見えるため固定名にする。
 */
export const MANUAL_DECK_TITLE = "手動追加";

const LEGACY_MANUAL_TITLE = /^手動追加\s*\(\d{4}-\d{2}-\d{2}\)$/;

/** 旧「手動追加 (YYYY-MM-DD)」だけを固定名に戻す（本人の命名は尊重）。 */
export function stableManualTitle(title: string): string {
  return LEGACY_MANUAL_TITLE.test(title.trim()) ? MANUAL_DECK_TITLE : title;
}

/**
 * issue #151/#178/#181: 自分で作ったデッキ（会話抽出・手動追加）か。
 * サンプルデッキ（bundled）と区別して、一覧で上に出したり編集対象にしたりする。
 */
export function isOwnDeck(deck: Deck): boolean {
  return (
    deck.source === "conversation" ||
    deck.source === "manual" ||
    deck.deckId === MANUAL_DECK_ID ||
    deck.deckId === CONVERSATION_DECK_ID
  );
}

/** 1行に収まる語の上限（誤って長文を貼ったときの保険）。 */
export const MAX_MANUAL_WORDS = 500;
const MAX_TERM_LEN = 80;
const MAX_TEXT_LEN = 300;

export interface ManualWordInput {
  term: string;
  meaning: string;
  example?: string;
  /**
   * Issue #383: 例文の和訳（任意）。未入力ならカードには英語の例文だけが出る。
   * 手動追加の語だけ和訳が無く「意味の確認に戻る」状態をやめるための欄。
   */
  exampleJa?: string;
  /** Issue #191: カタカナ読み（任意）。未入力ならカード裏に読みを出さない。 */
  reading?: string;
  /** Issue #191: 品詞（任意）。未入力ならバッジを出さない。 */
  partOfSpeech?: Word["partOfSpeech"];
}

/**
 * Issue #332: 書式が崩れた行は「黙って消す」のではなく、行番号と理由を返す。
 * 1 行だけ崩れた貼り付けで、その語が痕跡なく消えるのを防ぐ。
 */
export interface ManualLineIssue {
  /** 1 始まりの行番号（貼り付けたテキスト上の行）。 */
  line: number;
  reason: string;
}

export type ManualParseResult =
  | { ok: true; words: ManualWordInput[]; skipped: ManualLineIssue[] }
  | { ok: false; error: string };

/** 行が読めなかったときの理由（全行だめなときのエラーメッセージにも使う）。 */
const BAD_LINE_REASON = "語を入力してください（意味は後からでも入れられます）";

/** カタカナ読みらしいか（ひらがな・漢字・ラテン文字は含めない）。 */
const KATAKANA_RE = /^[\u30a1-\u30fa\u30fc\u3005\u30fb\s]+$/;

/**
 * Issue #383: 例文の和訳らしいか（かな・漢字を含む）。
 * 品詞名（動詞など）は先に partOfSpeechFromInput が拾うのでここへは来ない。
 */
const JAPANESE_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

/**
 * Issue #251: ヘルプに出す記入例。以前はタブ区切りの文字列を <code> に
 * 出していたが、HTML ではタブが空白に潰れるため、画面上の例をコピペすると
 * スペース区切りになり必ず弾かれた。そのまま貼って通るカンマ区切りを
 * 正本にし、ヘルプ表示とテストの両方でこの定数を使う。
 */
export const MANUAL_WORDS_EXAMPLE =
  "commute, 通勤する, I commute by train., コミュート, 動詞";

/**
 * 貼り付けテキストを行単位で解釈する。
 * 1行1語。[語]\t[意味]\t[例文(任意)]\t[読み(任意)]\t[品詞(任意)]\t[例文の和訳(任意)]、
 * またはカンマ区切りで [語],[意味],[例文(任意)…],[読み],[品詞],[例文の和訳]。
 * 空行と `#` 始まりの行（コメント）は無視する。崩れた行は行番号付きで弾く。
 * Issue #383: かな・漢字を含む列は例文の和訳として拾う（例文は英語のまま）。
 */
export function parseManualWords(text: string): ManualParseResult {
  const lines = text.split(/\r?\n/);
  const words: ManualWordInput[] = [];
  /** Issue #332: 書式が崩れた行（行番号 + 理由）を捨てずに集める。 */
  const skipped: ManualLineIssue[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith("#")) continue;

    const isTab = raw.includes("\t");
    const fields = isTab
      ? raw.split("\t").map((s) => s.trim())
      : raw.split(/\s*[,，]\s*/);

    const term = fields[0]?.trim() ?? "";
    const meaning = fields[1]?.trim() ?? "";

    // Issue #191: タブ区切りは位置で厳密に割り当てる。
    // カンマ区切りは例文にカンマが入りうるので、4つ目以降が
    // 「カタカナ読み」か「既知の品詞名」のときだけ読み/品詞として拾う
    // （既存の `語, 意味, 例文` 解釈を壊さないため）。
    const rest = fields.slice(2);
    const exampleParts: string[] = [];
    let reading: string | undefined;
    let exampleJa: string | undefined;
    let partOfSpeech: Word["partOfSpeech"] | undefined;

    rest.forEach((field, idx) => {
      if (!field) return;
      if (isTab) {
        if (idx === 0) exampleParts.push(field);
        else if (idx === 1) reading = field;
        else if (idx === 2) partOfSpeech = partOfSpeechFromInput(field);
        // Issue #383: タブ区切りの4つ目以降に和文があれば例文の和訳として拾う。
        else if (!exampleJa && JAPANESE_RE.test(field)) exampleJa = field;
        else exampleParts.push(field);
        return;
      }
      const pos = partOfSpeechFromInput(field);
      if (pos && !partOfSpeech) {
        partOfSpeech = pos;
        return;
      }
      if (!reading && KATAKANA_RE.test(field)) {
        reading = field;
        return;
      }
      // Issue #383: かな・漢字を含む列は（品詞・読みに該当しない限り）例文の和訳。
      // 例文そのものは英語のままにして、和訳だけを足せるようにする。
      if (!exampleJa && JAPANESE_RE.test(field)) {
        exampleJa = field;
        return;
      }
      exampleParts.push(field);
    });

    const example = exampleParts.join(", ").trim();

    if (!term) {
      skipped.push({ line: i + 1, reason: BAD_LINE_REASON });
      continue;
    }

    words.push({
      term: term.slice(0, MAX_TERM_LEN),
      // Issue #333: 意味は任意。空なら「意味未設定」で保持し、後から編集で埋める。
      meaning: (meaning || MEANING_UNSET).slice(0, MAX_TEXT_LEN),
      ...(example ? { example: example.slice(0, MAX_TEXT_LEN) } : {}),
      ...(exampleJa ? { exampleJa: exampleJa.slice(0, MAX_TEXT_LEN) } : {}),
      ...(reading ? { reading: reading.slice(0, MAX_TERM_LEN) } : {}),
      ...(partOfSpeech ? { partOfSpeech } : {}),
    });
  }

  if (words.length === 0) {
    // Issue #332: 1 行でも読めていれば、その語は追加して落ちた行だけ知らせる。
    // 全行だめなときだけ従来どおりのエラー文（行番号 + 記入例）を返す。
    if (skipped.length > 0) {
      return {
        ok: false,
        error: `${skipped[0].line}行目: ${BAD_LINE_REASON}。例: ${MANUAL_WORDS_EXAMPLE}`,
      };
    }
    return { ok: false, error: "追加する語がありません" };
  }
  if (words.length > MAX_MANUAL_WORDS) {
    return {
      ok: false,
      error: `一度に追加できるのは ${MAX_MANUAL_WORDS} 語までです（${words.length} 語）`,
    };
  }
  return { ok: true, words, skipped };
}

/** 手動語 → wordSchema 検証を通る Word に変換する。 */
function manualToWord(item: ManualWordInput, index: number): Word {
  return {
    wordId: termToWordId(item.term, index),
    term: item.term,
    // wordSchema は reading を必須にする（Issue #191 の描画側は
    // "—" を「未設定」として扱い、読み行そのものを出さない）。
    reading:
      item.reading?.trim() ||
      (/[^\u0020-\u007e]/.test(item.term) ? item.term : "—"),
    meaning: item.meaning || MEANING_UNSET,
    ...(item.partOfSpeech ? { partOfSpeech: item.partOfSpeech } : {}),
    // Issue #383: 例文の和訳が入っていればカード裏に併記する（無ければ英語だけ）。
    examples: [
      {
        en: item.example || item.term,
        ...(item.exampleJa?.trim() ? { ja: item.exampleJa.trim() } : {}),
      },
    ],
    tags: ["manual"],
  };
}

/** meaning の重複を連番で回避（validateDeckConsistency 対策）。 */
function uniqueMeaning(meaning: string, seen: Set<string>): string {
  // Issue #333: 「意味未設定」は同じ表示のまま複数語に持たせたい（連番を付けない）。
  // 未設定語はクイズ生成から除外するので、重複しても選択肢は壊れない。
  if (meaning === MEANING_UNSET) return meaning;
  if (!seen.has(normalizeTermKey(meaning))) {
    seen.add(normalizeTermKey(meaning));
    return meaning;
  }
  for (let n = 2; ; n++) {
    const candidate = `${meaning} (${n})`;
    if (!seen.has(normalizeTermKey(candidate))) {
      seen.add(normalizeTermKey(candidate));
      return candidate;
    }
  }
}

export function buildManualDeck(
  words: ManualWordInput[],
  opts: { now: string; level?: Deck["level"] },
): Deck {
  const meanings = new Set<string>();
  const built: Word[] = words.map((w, i) => {
    const word = manualToWord(w, i);
    word.meaning = uniqueMeaning(word.meaning, meanings);
    return word;
  });
  return {
    schemaVersion: "1.0",
    deckId: MANUAL_DECK_ID,
    level: opts.level ?? "intermediate",
    title: MANUAL_DECK_TITLE,
    description: "自分で入力した単語デッキ",
    source: "manual",
    lessons: [
      {
        lessonId: "manual",
        title: "追加した単語",
        words: built,
        quizzes: [],
      },
    ],
  };
}

/**
 * Issue #181: 自分のデッキを後から直す（名前変更・語の編集・語の削除）。
 *
 * aki の指摘: 「入れたら最後、直せない」。ここでは純関数だけを提供し、
 * 保存は呼び出し側（DeckHome）が storage.saveUserDeck / deleteUserDeck で行う。
 */

export const MAX_DECK_TITLE_LEN = 60;

export type DeckEditResult =
  | { ok: true; deck: Deck }
  | { ok: false; error: string };

/** デッキ名を変更する。空文字は無視（既存をそのまま返す）。 */
export function renameDeck(deck: Deck, title: string): Deck {
  const trimmed = title.trim().slice(0, MAX_DECK_TITLE_LEN);
  if (!trimmed) return deck;
  return { ...deck, title: trimmed };
}

/** 編集対象の語を探す（手動/会話デッキは最初のレッスンに語がまとまっている）。 */
function firstLessonWords(deck: Deck): Word[] | null {
  return deck.lessons[0]?.words ?? null;
}

function replaceWords(deck: Deck, words: Word[]): Deck {
  const lesson = deck.lessons[0];
  if (!lesson) return deck;
  return {
    ...deck,
    lessons: [{ ...lesson, words }, ...deck.lessons.slice(1)],
  };
}

/**
 * 語を編集する。term / meaning の重複（正規化一致）は弾く。
 * wordId は据え置き（SRS の復習履歴と紐づいているため変えない）。
 */
export function editDeckWord(
  deck: Deck,
  wordId: string,
  input: ManualWordInput,
): DeckEditResult {
  const words = firstLessonWords(deck);
  if (!words) return { ok: false, error: "デッキにレッスンがありません" };
  const index = words.findIndex((w) => w.wordId === wordId);
  if (index < 0) return { ok: false, error: "語が見つかりません" };

  const term = input.term.trim();
  // Issue #333: 意味は後から埋められる（空なら「意味未設定」に戻す）。
  const meaning = input.meaning.trim() || MEANING_UNSET;
  if (!term) {
    return { ok: false, error: "語を入力してください" };
  }

  const termKey = normalizeTermKey(term);
  const meaningKey = hasRealMeaning(meaning) ? normalizeTermKey(meaning) : null;
  for (let i = 0; i < words.length; i++) {
    if (i === index) continue;
    if (normalizeTermKey(words[i].term) === termKey) {
      return { ok: false, error: "同じ語がすでにデッキにあります" };
    }
    if (
      meaningKey &&
      hasRealMeaning(words[i].meaning) &&
      normalizeTermKey(words[i].meaning) === meaningKey
    ) {
      return { ok: false, error: "同じ意味がすでにデッキにあります" };
    }
  }

  const example = input.example?.trim();
  const exampleJa = input.exampleJa?.trim();
  const updated: Word = {
    ...words[index],
    term,
    // wordSchema は reading を必須にする（manualToWord と同じ規則）。
    reading:
      input.reading?.trim() ||
      (/[^\u0020-\u007e]/.test(term) ? term : "—"),
    meaning,
    examples: [
      {
        en: example || term,
        ...(exampleJa ? { ja: exampleJa } : {}),
      },
    ],
    ...(input.partOfSpeech
      ? { partOfSpeech: input.partOfSpeech }
      : { partOfSpeech: words[index].partOfSpeech }),
  };
  const next = words.map((w, i) => (i === index ? updated : w));
  return { ok: true, deck: replaceWords(deck, next) };
}

/**
 * 語を削除する。lessonSchema が words を min(1) で要求するため、
 * 最後の1語は削除できない（デッキごと削除する導線に誘導する）。
 */
export function removeDeckWord(deck: Deck, wordId: string): DeckEditResult {
  const words = firstLessonWords(deck);
  if (!words) return { ok: false, error: "デッキにレッスンがありません" };
  const next = words.filter((w) => w.wordId !== wordId);
  if (next.length === words.length) {
    return { ok: false, error: "語が見つかりません" };
  }
  if (next.length === 0) {
    return {
      ok: false,
      error: "最後の1語は削除できません。デッキごと削除してください",
    };
  }
  return { ok: true, deck: replaceWords(deck, next) };
}

/**
 * Issue #275（残作業）: 既にある語をどう扱うか。
 * - "skip":   意味が違っても既存を残す（従来動作）
 * - "update": 入力の意味で既存カードの意味を上書きする（wordId は変えない）
 */
export type DuplicatePolicy = "skip" | "update";

/**
 * 既存の手動デッキへの追加マージ。term 重複（正規化一致）は既定でスキップし、
 * wordId / meaning 衝突は連番で回避したまま返す。
 *
 * Issue #275: 重複で弾いた件数（skipped）も返す。呼び出し側が「追加した」
 * のか「既にあったのでスキップした」のかを黙って捨てないために使う。
 * duplicatePolicy: "update" のときは重複語の意味を上書きし、その件数を
 * updated で返す（追加0件でも意味だけ更新できる）。
 */
export function mergeIntoManualDeck(
  existing: Deck,
  words: ManualWordInput[],
  opts: {
    now: string;
    level?: Deck["level"];
    duplicatePolicy?: DuplicatePolicy;
  },
): { deck: Deck; added: number; skipped: number; updated: number } {
  const lesson = existing.lessons[0];
  if (!lesson) {
    return { deck: existing, added: 0, skipped: words.length, updated: 0 };
  }

  const policy = opts.duplicatePolicy ?? "skip";
  const existingByKey = new Map(
    lesson.words.map((w) => [normalizeTermKey(w.term), w] as const),
  );
  const seen = new Set(existingByKey.keys());
  const fresh: ManualWordInput[] = [];
  // wordId → 新しい意味（同じ語を2回書かれたら最後の入力が勝つ）
  const meaningUpdates = new Map<string, string>();
  for (const w of words) {
    const key = normalizeTermKey(w.term);
    if (!key || seen.has(key)) {
      if (key && policy === "update") {
        const hit = existingByKey.get(key);
        const nextMeaning = w.meaning.trim();
        // 意味が変わらないなら「更新」とは言わない（通知の数字を濁さない）。
        // Issue #333: 未設定（空で追加）で既存の意味を消さない。
        if (
          hit &&
          hasRealMeaning(nextMeaning) &&
          normalizeTermKey(nextMeaning) !== normalizeTermKey(hit.meaning)
        ) {
          meaningUpdates.set(hit.wordId, nextMeaning);
        }
      }
      continue;
    }
    seen.add(key);
    fresh.push(w);
  }
  if (fresh.length === 0 && meaningUpdates.size === 0) {
    return { deck: existing, added: 0, skipped: words.length, updated: 0 };
  }

  const meanings = new Set(
    lesson.words.map((w) => normalizeTermKey(w.meaning)),
  );
  let nextIndex = lesson.words.length;
  const addedWords: Word[] = [];
  for (const item of fresh) {
    const word = manualToWord(item, nextIndex);
    while (lesson.words.some((w) => w.wordId === word.wordId)) {
      nextIndex += 1;
      word.wordId = termToWordId(word.term, nextIndex);
    }
    word.meaning = uniqueMeaning(word.meaning, meanings);
    nextIndex += 1;
    addedWords.push(word);
  }

  const updatedWords: Word[] = lesson.words.map((w) => {
    const nextMeaning = meaningUpdates.get(w.wordId);
    return nextMeaning ? { ...w, meaning: nextMeaning } : w;
  });

  const deck: Deck = {
    ...existing,
    level: opts.level ?? existing.level,
    // Issue #289: 追加のたびにタイトルの日付を書き換えない。
    title: stableManualTitle(existing.title),
    lessons: [
      { ...lesson, words: [...updatedWords, ...addedWords] },
      ...existing.lessons.slice(1),
    ],
  };
  return {
    deck,
    added: addedWords.length,
    // 追加でも意味更新でもなかった行（重複スキップ・空行など）。合計は words.length に一致。
    skipped: words.length - addedWords.length - meaningUpdates.size,
    updated: meaningUpdates.size,
  };
}
