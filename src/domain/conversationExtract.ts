/**
 * Self-Improve: 会話ログからの学習コンテンツ自動抽出 (issue #19)
 *
 * 英会話画面のチャットログを LLM に送信し、語彙・表現・文法誤りを
 * ExtractedContent として抽出する。#16/#17 と同じ方針:
 * LLM 出力は Zod で検証 + サニタイズしてから「提案」として返し、
 * デッキへの保存はユーザー承認後（#20 の承認UXに接続）。
 *
 * - buildExtractPrompt(): 純粋関数。会話ログをプロンプト化
 * - parseExtractionResult(): JSON抽出 + Zod検証 + クランプ
 * - extractContentWithLlm(): #18 requestLlmChat で抽出実行
 * - extractedToWord(): ExtractedContent → 既存コンテンツスキーマの Word 変換
 * - dedupeExtracted(): 既存デッキ語彙・バッチ内重複の除去
 */

import { z } from "zod";
import type { Deck, Word } from "../content/schema";
import { requestLlmChat } from "./llm";
import type { LlmProviderConfig } from "./llm";
import type { ChatMessage } from "./conversation";
import { extractJsonObject } from "./quizGeneration";

// ---------------------------------------------------------------------------
// 抽出データ型（issue #19 の仕様どおり）
// ---------------------------------------------------------------------------

export type ExtractedType = "vocabulary" | "expression" | "grammar-correction";

/** 品詞（issue #168: 抽出デッキが全部 "other" になる問題への対処） */
const POS_VALUES = [
  "noun",
  "verb",
  "adjective",
  "adverb",
  "preposition",
  "conjunction",
  "pronoun",
  "determiner",
  "exclamation",
  "other",
] as const;

export interface ExtractedContent {
  type: ExtractedType;
  sourceMessageId: string;
  sourceText: string;
  term: string;
  reading?: string;
  meaning: string;
  example: string;
  /** issue #201: 例文の和訳。未提供なら ja 欄は出さない（英語を和訳欄に出さない） */
  exampleJa?: string;
  correctedVersion?: string;
  explanation?: string;
  partOfSpeech?: (typeof POS_VALUES)[number];
}

/** 上限（LLM の冗長出力をアプリのスケールに合わせる） */
export const MAX_EXTRACTED_ITEMS = 8;
const MAX_TEXT_LEN = 300;
const MAX_TERM_LEN = 80;

const extractedItemSchema = z.object({
  type: z.enum(["vocabulary", "expression", "grammar-correction"]),
  sourceMessageIndex: z.number().int().min(0).optional(),
  sourceText: z.string().max(MAX_TEXT_LEN).default(""),
  term: z.string().min(1).max(MAX_TERM_LEN),
  reading: z.string().max(MAX_TERM_LEN).optional(),
  meaning: z.string().min(1).max(MAX_TEXT_LEN),
  example: z.string().max(MAX_TEXT_LEN).default(""),
  exampleJa: z.string().max(MAX_TEXT_LEN).optional(),
  correctedVersion: z.string().max(MAX_TEXT_LEN).optional(),
  explanation: z.string().max(MAX_TEXT_LEN).optional(),
  partOfSpeech: z.enum(POS_VALUES).optional(),
});

const extractionSchema = z.object({
  items: z.array(extractedItemSchema).max(50), // 異常に長い出力はエラー、実用上限への切詰めは後段の slice
});

export type ExtractionItem = z.infer<typeof extractedItemSchema>;

// ---------------------------------------------------------------------------
// プロンプト
// ---------------------------------------------------------------------------

/** 会話として送り込む最大ターン数（先頭・末尾を保持し、中央を端折る） */
const MAX_TURNS_IN_PROMPT = 30;

function trimTranscript(messages: ChatMessage[]): ChatMessage[] {
  if (messages.length <= MAX_TURNS_IN_PROMPT) return messages;
  const head = messages.slice(0, MAX_TURNS_IN_PROMPT / 2);
  const tail = messages.slice(-MAX_TURNS_IN_PROMPT / 2);
  return [...head, ...tail];
}

export function buildExtractPrompt(messages: ChatMessage[]): string {
  const transcript = trimTranscript(messages)
    // Issue #133: アプリ自身が出した通知（TTS未対応・送信失敗など kind:"error"）は
    // PARTNER の発言ではない。transcript に混ざると抽出語彙がその警告文に引っ張られる。
    .filter((m) => m.role !== "system" && m.kind !== "error")
    .map(
      (m, i) =>
        `[${i}] ${m.role === "user" ? "LEARNER" : "PARTNER"}: ${m.content.slice(0, MAX_TEXT_LEN)}`,
    )
    .join("\n");

  return `You are a learning-content extractor for a Japanese English learner (CEFR B1-B2). Below is a conversation transcript; the LEARNER is a Japanese speaker.

${transcript}

Extract at most 5 items that are worth REVIEWING as flashcards. Only pick things actually present in the transcript, prioritizing:
1. "vocabulary": a useful or uncommon word from the PARTNER's messages the learner likely didn't know.
2. "expression": a set phrase / idiom used naturally in the conversation.
3. "grammar-correction": a mistake in a LEARNER message, with the correct version.

Rules:
- term: the word or expression to learn. EXCEPTION for "grammar-correction": term MUST be the LEARNER's own incorrect sentence, copied from their message as written. Never put the corrected expression there.
- meaning: a short Japanese definition or explanation.
- example: a natural example sentence taken from or adapted from the transcript.
- exampleJa: the Japanese translation of "example". Always provide it (the learner reads this as the example's translation). Do NOT copy English source text here.
- sourceText: the transcript fragment the item came from (kept for reference; never shown as a translation). For "grammar-correction" this MUST be the LEARNER message that contains the mistake, verbatim.
- correctedVersion: REQUIRED for grammar-correction (the fixed sentence); omit otherwise.
- explanation: for grammar-correction, a 1-sentence Japanese explanation of the mistake.
- partOfSpeech: for vocabulary/expression items, one of "noun","verb","adjective","adverb","preposition","conjunction","pronoun","determiner","exclamation","other". Use "other" only if unsure.
- sourceMessageIndex: the [n] index of the message the item came from.
- Skip greetings and filler. If nothing is worth extracting, return an empty items array.

Respond with ONLY a JSON object, no markdown fences, no commentary:
{"items":[{"type":"vocabulary","sourceMessageIndex":3,"sourceText":"...","term":"...","reading":"...","meaning":"...","example":"...","partOfSpeech":"noun"}]}`;
}

// ---------------------------------------------------------------------------
// 解析 + サニタイズ（LLM 出力は絶対に素で信用しない）
// ---------------------------------------------------------------------------

export class ExtractionError extends Error {
  /**
   * Issue #188: 生のスキーマパス（items.0.term: Required 等）は開発者向け。
   * UI では日本語の一言を出し、この技術情報は「詳しく」の中に隠す。
   */
  details?: string;
  constructor(message: string, details?: string) {
    super(message);
    this.name = "ExtractionError";
    this.details = details;
  }
}

function cleanText(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .replace(/[<>]/g, "") // 念のため HTML タグ片を除去
    .trim()
    .slice(0, MAX_TEXT_LEN);
}

/**
 * LLM 応答を解析して ExtractedContent[] を返す。
 * sourceMessageIndex は会話の messageIds に解決される。解決できなければ
 * sourceText がある項のみ sourceMessageId="" で許容（UI は本文で示す）。
 */
export function parseExtractionResult(
  text: string,
  messages: ChatMessage[],
): ExtractedContent[] {
  const jsonText = extractJsonObject(text);
  if (!jsonText) {
    throw new ExtractionError(
      "LLM応答からJSONを解析できませんでした。もう一度試行してください。",
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonText);
  } catch {
    throw new ExtractionError(
      "LLM応答のJSONが不正です。もう一度試行してください。",
    );
  }
  const parsed = extractionSchema.safeParse(parsedJson);
  if (!parsed.success) {
    // Issue #188: 「items.0.term: Required」を素で出しても何を直せばいいか
    // 分からない（利用者のミスではなく LLM の応答形式違い）。日本語の一言を
    // 前面に出し、生のパスは details に退避して「詳しく」で見せる。
    throw new ExtractionError(
      "このモデルは応答形式が想定と違います。別のモデルを試すか、設定の「接続テスト」を確認してください。",
      `抽出結果のスキーマ検証に失敗しました: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .slice(0, 3)
        .join(" / ")}`,
    );
  }

  const nonSystem = messages.filter((m) => m.role !== "system");
  const out: ExtractedContent[] = [];
  for (const item of parsed.data.items.slice(0, MAX_EXTRACTED_ITEMS)) {
    const term = cleanText(item.term);
    const meaning = cleanText(item.meaning);
    if (!term || !meaning) continue;
    if (
      item.type === "grammar-correction" &&
      !cleanText(item.correctedVersion ?? "")
    ) {
      continue; // 修正案なしの文法項目は学習カードとして不完全
    }
    const indexed =
      item.sourceMessageIndex !== undefined
        ? nonSystem[item.sourceMessageIndex]
        : undefined;
    const matched = nonSystem.find((m) =>
      m.content.includes(cleanText(item.term)),
    );
    // issue #226: 文法訂正の ✗ は「学習者が実際に言った文」でなければ意味が無い。
    // LLM は PARTNER の文や気に入った表現を term/sourceText に入れてくることがあるため、
    // grammar-correction の原文は必ず LEARNER (role="user") の発話から解決する。
    const learnerMessages = nonSystem.filter((m) => m.role === "user");
    const llmSourceText = cleanText(item.sourceText);
    // 直接の手がかり（index / term一致 / sourceText一致）が PARTNER を指す場合は採らない。
    let grammarSource = [
      indexed,
      matched,
      llmSourceText
        ? learnerMessages.find((m) => m.content.includes(llmSourceText))
        : undefined,
    ].find((m) => m?.role === "user");
    if (item.type === "grammar-correction" && !grammarSource && indexed) {
      // PARTNER の直後に「訂正」が来る並びなので、直前の LEARNER 発話を原文とみなす。
      for (let i = nonSystem.indexOf(indexed); i >= 0; i--) {
        if (nonSystem[i].role === "user") {
          grammarSource = nonSystem[i];
          break;
        }
      }
    }
    const source =
      item.type === "grammar-correction" ? grammarSource : (indexed ?? matched);
    const rawSourceText = cleanText(llmSourceText || source?.content || "");
    // LLM の sourceText が学習者の発話に含まれない（＝訂正文や PARTNER の文）なら、
    // 学習者のメッセージ本文を採る。断片が含まれるなら断片のほうが読みやすい。
    const sourceText =
      item.type === "grammar-correction" &&
      source?.role === "user" &&
      !source.content.includes(rawSourceText)
        ? cleanText(source.content)
        : rawSourceText;
    out.push({
      type: item.type,
      sourceMessageId: source?.id ?? "",
      sourceText,
      term,
      ...(item.reading ? { reading: cleanText(item.reading) } : {}),
      meaning,
      example: cleanText(item.example),
      ...(item.exampleJa ? { exampleJa: cleanText(item.exampleJa) } : {}),
      ...(item.correctedVersion
        ? { correctedVersion: cleanText(item.correctedVersion) }
        : {}),
      ...(item.explanation ? { explanation: cleanText(item.explanation) } : {}),
      ...(item.partOfSpeech ? { partOfSpeech: item.partOfSpeech } : {}),
    });
  }
  return out;
}

export function assertEnoughConversationMessages(
  messages: ChatMessage[],
): void {
  const turns = messages.filter((m) => m.role === "user").length;
  if (turns < 2) {
    throw new ExtractionError(
      "抽出には少なくとも2回のあなたの発話が必要です。会話を続けてから再試行してください。",
    );
  }
}

export async function extractContentWithLlm(opts: {
  providers: LlmProviderConfig[];
  messages: ChatMessage[];
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ExtractedContent[]> {
  assertEnoughConversationMessages(opts.messages);
  const result = await requestLlmChat({
    providers: opts.providers,
    messages: [{ role: "user", content: buildExtractPrompt(opts.messages) }],
    maxTokens: 1500,
    temperature: 0.3,
    timeoutMs: opts.timeoutMs ?? 30_000,
    signal: opts.signal,
  });
  return parseExtractionResult(result.content, opts.messages);
}

// ---------------------------------------------------------------------------
// 既存コンテンツスキーマへの変換（ユーザーデッキ保存用、issue #19 の保存先仕様）
// ---------------------------------------------------------------------------

/** slugSchema 互換の wordId を作る（小文字英数字とハイフンのみ、64字） */
export function termToWordId(term: string, index: number): string {
  const base = term
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "term"}-${index}`;
}

const PART_OF_SPEECH_HINTS: [RegExp, Word["partOfSpeech"]][] = [
  [/\b(verb|v\.|動詞)\b/i, "verb"],
  [/\b(noun|n\.|名詞)\b/i, "noun"],
  [/\b(adjective|adj\.|形容詞)\b/i, "adjective"],
  [/\b(adverb|adv\.|副詞)\b/i, "adverb"],
];

function guessPartOfSpeech(item: ExtractedContent): Word["partOfSpeech"] {
  // Issue #168: LLM が品詞を返したらそれを優先（ヒント推定は全部 "other" に落ちていた）。
  if (item.partOfSpeech) return item.partOfSpeech;
  const hintSource = `${item.reading ?? ""} ${item.meaning} ${item.explanation ?? ""}`;
  for (const [re, pos] of PART_OF_SPEECH_HINTS) {
    if (re.test(hintSource)) return pos;
  }
  return "other";
}

/**
 * ExtractedContent → Word（deckSchema/wordSchema 検証を通る形）。
 * grammar-correction は term=誤文 / correctedVersion を note に載せる。
 */
export function extractedToWord(item: ExtractedContent, index: number): Word {
  const term =
    item.type === "grammar-correction"
      ? item.term.slice(0, MAX_TERM_LEN)
      : item.term;
  const word: Word = {
    wordId: termToWordId(term, index),
    term,
    reading:
      item.reading?.trim() || (/[^\u0020-\u007e]/.test(term) ? term : "—"),
    meaning: item.meaning,
    examples: [
      {
        en: item.example || (item.correctedVersion ?? term),
        // issue #201: ここには以前 sourceText（会話の英語原文）を入れていたため、
        // カードの和訳欄に英語が出ていた。和訳は LLM から受け取った exampleJa のみ。
        ...(item.exampleJa
          ? { ja: item.exampleJa.slice(0, MAX_TEXT_LEN) }
          : {}),
      },
    ],
    partOfSpeech: guessPartOfSpeech(item),
    tags: ["conversation", item.type],
  };
  if (item.correctedVersion) {
    // issue #226: ✗ には「覚える表現 (term)」ではなく学習者が実際に言った文を出す。
    // grammar-correction では sourceText が学習者の原文。無ければ term が誤文。
    const wrong =
      item.type === "grammar-correction" && item.sourceText.trim()
        ? item.sourceText
        : item.term;
    const showWrong =
      normalizeTermKey(wrong) !== normalizeTermKey(item.correctedVersion);
    word.note = `${showWrong ? `✗ ${wrong}\n` : ""}✓ ${item.correctedVersion}${item.explanation ? `\n${item.explanation}` : ""}`;
  } else if (item.explanation) {
    word.note = item.explanation;
  }
  // Issue #233: どの発言から拾った語なのかをカード裏にも残す。LLM が別の文を
  // 拾っていても、カード単体で「会話に無い語だ」と気づけるようにする。
  // grammar-correction は ✗ 行がすでに学習者の原文なので重複させない。
  // Issue #273: 引用文に語の根拠が無いときは「出典」とだけ書くと嘘になるので、
  // 根拠未確認であることがカード単体で分かるようにする。
  const source = item.sourceText.trim();
  if (item.type !== "grammar-correction" && source) {
    const label = containsTermOrStem(source, item.term)
      ? "出典"
      : "出典（この文に語は見つかりません）";
    const quote = `${label}: 「${source.slice(0, MAX_TEXT_LEN)}」`;
    word.note = word.note ? `${word.note}\n${quote}` : quote;
  }
  return word;
}

// ---------------------------------------------------------------------------
// 重複チェック（既存デッキに同じ語がある場合のマージ戦略: スキップ）
// ---------------------------------------------------------------------------

/**
 * Issue #233: 引用文（元の発言）に語句が含まれるか。記号・大文字小文字の
 * 揺れは normalizeTermKey で吸収する。空の term は「判定不能」として true。
 */
export function containsPhrase(source: string, term: string): boolean {
  const key = normalizeTermKey(term);
  if (!key) return true;
  return normalizeTermKey(source).includes(key);
}

/** 語幹一致に使う最小の語長（これ未満は完全一致のみ＝誤検知を避ける） */
const STEM_MIN_TERM_LEN = 5;
/** 語幹として見る先頭文字数（overpack → overp で overpacked を拾う） */
const STEM_PREFIX_LEN = 5;

/**
 * Issue #273: 引用文に語句「またはその活用形」が含まれるか。
 * 語彙は overpack → overpacked / overpacking のように語形が変わるため、
 * 完全一致だけだと根拠がある項目まで「幻覚」と誤判定してしまう。
 * そこで正規化一致 → 語幹（先頭 STEM_PREFIX_LEN 文字）一致の順で判定する。
 * 短い語（4文字以下）は語幹一致させるといろいろ拾いすぎるので完全一致のみ。
 */
export function containsTermOrStem(source: string, term: string): boolean {
  const key = normalizeTermKey(term);
  if (!key) return true;
  const src = normalizeTermKey(source);
  if (!src) return false;
  if (src.includes(key)) return true;
  const srcWords = src.split(" ");
  return key.split(" ").every((token) => {
    if (!token) return true;
    if (src.includes(token)) return true;
    if (token.length < STEM_MIN_TERM_LEN) return false;
    const stem = token.slice(0, STEM_PREFIX_LEN);
    return srcWords.some((w) => w.startsWith(stem));
  });
}

/**
 * Issue #273（#238 の拡張）: 元の発言に語句の根拠が見つからない学習項目か。
 * 以前は grammar-correction だけを対象にしていたが、語彙・表現も
 * 会話に出てこない語が既定 ON でデッキに入っていたため全 type に広げた。
 */
export function needsSourceWarning(item: ExtractedContent): boolean {
  const source = item.sourceText?.trim();
  if (!source) return false;
  return !containsTermOrStem(source, item.term);
}

/**
 * Issue #324: 文法訂正の correctedVersion が原文と「空白・大文字小文字・句読点」
 * 以外で変わっていない（＝空振りの訂正）。✓ で通すと直したつもりになるため、
 * 既定 OFF にして「訂正内容を取得できませんでした」と出す。
 * 原文は学習者の発話（sourceText）を優先し、無ければ term（誤文）を使う。
 */
export function isFutileCorrection(item: ExtractedContent): boolean {
  if (item.type !== "grammar-correction") return false;
  if (!item.correctedVersion?.trim()) return false;
  const original = item.sourceText.trim() || item.term;
  return normalizeTermKey(original) === normalizeTermKey(item.correctedVersion);
}

/** 比較用の正規化キー（小文字化・句読点除去・空白圧縮） */
export function normalizeTermKey(term: string): string {
  return term
    .toLowerCase()
    .replace(/[.,!?;:'"()（）【】""]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 既存デッキの語彙（term 群）とバッチ内重複を除いた残りを返す。
 * マージ戦略は「新規のみ追加」（既存カードの復習状態を上書きしないため）。
 */
export function dedupeExtracted(
  items: ExtractedContent[],
  existingTerms: string[],
): ExtractedContent[] {
  const seen = new Set(existingTerms.map(normalizeTermKey));
  const out: ExtractedContent[] = [];
  for (const item of items) {
    const key = normalizeTermKey(item.term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 会話抽出デッキの組み立て / マージ（issue #19 保存先: source: "conversation"）
// ---------------------------------------------------------------------------

export const CONVERSATION_DECK_ID = "conversation-extract";

/**
 * Issue #289: 追加のたびにタイトルの日付が変わると「毎日新しいデッキが増える」
 * ように見え、復習の置き場所が定まらない。抽出語は1つのデッキに寄せ、日付は
 * タイトルに入れない（語ごとの追加日時は保存レコード側が持つ）。
 */
export const CONVERSATION_DECK_TITLE = "会話から抽出";

const LEGACY_CONVERSATION_TITLE = /^会話から抽出\s*\(\d{4}-\d{2}-\d{2}\)$/;

/**
 * 旧バージョンが付けた「会話から抽出 (YYYY-MM-DD)」を固定名に戻す。
 * 本人が #181 で付けた独自の名前はそのまま残す（勝手にリネームしない）。
 */
export function stableConversationTitle(title: string): string {
  return LEGACY_CONVERSATION_TITLE.test(title.trim())
    ? CONVERSATION_DECK_TITLE
    : title;
}

/** validateDeckConsistency 相当（term/meaning/wordId の一意性）を満たすよう連番で避ける */
function ensureUniqueMeaning(meaning: string, seen: Set<string>): string {
  const key = normalizeTermKey(meaning);
  if (!seen.has(key)) {
    seen.add(key);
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

export function buildConversationDeck(
  items: ExtractedContent[],
  opts: { now: string; level?: Deck["level"] },
): Deck {
  const meanings = new Set<string>();
  const words: Word[] = [];
  items.forEach((item, i) => {
    const word = extractedToWord(item, i);
    word.meaning = ensureUniqueMeaning(word.meaning, meanings);
    words.push(word);
  });
  return {
    schemaVersion: "1.0",
    deckId: CONVERSATION_DECK_ID,
    level: opts.level ?? "intermediate",
    title: CONVERSATION_DECK_TITLE,
    description: "英会話ログからLLMが抽出した語彙・表現・文法訂正のデッキ",
    source: "conversation",
    lessons: [
      {
        lessonId: "extracted",
        title: "この会話から",
        words,
        quizzes: [],
      },
    ],
  };
}

/**
 * 既存の会話デッキへの追加マージ。term重複（正規化一致）の語はスキップし、
 * meaning 衝突は連番で回避して validateDeckConsistency を満たしたまま返す。
 * 追加があった場合のみ updatedAt を進める。
 */
export function mergeIntoConversationDeck(
  existing: Deck,
  items: ExtractedContent[],
  opts: { now: string; level?: Deck["level"] },
): { deck: Deck; added: number } {
  const lesson = existing.lessons[0];
  if (!lesson) return { deck: existing, added: 0 };
  const existingTerms = lesson.words.map((w) => w.term);
  const fresh = dedupeExtracted(items, existingTerms);
  if (fresh.length === 0) return { deck: existing, added: 0 };

  const meanings = new Set(lesson.words.map((w) => w.meaning));
  let nextIndex = lesson.words.length;
  const addedWords: Word[] = [];
  for (const item of fresh) {
    const word = extractedToWord(item, nextIndex);
    // wordId 衝突回避（termToWordId は index 連番なので語彙数から続番を採る）
    while (lesson.words.some((w) => w.wordId === word.wordId)) {
      nextIndex += 1;
      word.wordId = termToWordId(word.term, nextIndex);
    }
    word.meaning = ensureUniqueMeaning(word.meaning, meanings);
    nextIndex += 1;
    addedWords.push(word);
  }
  const deck: Deck = {
    ...existing,
    // Issue #151: 追加時に選んだレベルを反映する（未指定なら既存を維持）
    level: opts.level ?? existing.level,
    // Issue #289: 日付入りのタイトルを毎回書き換えない（固定名に寄せる）。
    title: stableConversationTitle(existing.title),
    lessons: [
      { ...lesson, words: [...lesson.words, ...addedWords] },
      ...existing.lessons.slice(1),
    ],
  };
  return { deck, added: addedWords.length };
}
