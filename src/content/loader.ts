import { parseDeckSafe, hasRealMeaning } from "./schema";
import type { Deck, Lesson, Quiz, Word } from "./schema";

import beginnerCore from "./data/beginner-core.json";
import intermediateWorkplace from "./data/intermediate-workplace.json";
import advancedAcademic from "./data/advanced-academic.json";

const BUNDLED_DECK_FILES = [
  { name: "beginner-core.json", data: beginnerCore },
  { name: "intermediate-workplace.json", data: intermediateWorkplace },
  { name: "advanced-academic.json", data: advancedAcademic },
];

export interface LoadedDeck {
  deck: Deck;
  source: "bundled";
  url: string;
}

/**
 * Issue #186: クイズ生成に必要な最低語数。以前は 4 が loader 内に直書きされ、
 * UI 側（会話抽出の「今すぐ学習」導線）はこの閾値を知らずにクイズ画面へ送り、
 * 3語以下のレッスンで「クイズがありません」の行き止まりになっていた。
 */
export const MIN_QUIZ_WORDS = 4;


export interface LoadError {
  url: string;
  reason: string;
}

/**
 * Load bundled decks from statically imported JSON.
 * No network fetch — works identically in dev, build, and production.
 */
export async function loadBundledDecks(): Promise<{
  decks: LoadedDeck[];
  errors: LoadError[];
}> {
  const decks: LoadedDeck[] = [];
  const errors: LoadError[] = [];

  for (const { name, data } of BUNDLED_DECK_FILES) {
    const url = name;
    try {
      // 層1 — Zod 検証
      const parsed = parseDeckSafe(data);
      if (parsed.ok === false) {
        const reason = parsed.issues.map(formatZodIssue).join("; ");
        errors.push({ url, reason });
        continue;
      }

      // 層2 — 整合性検証
      const consistency = validateDeckConsistency(parsed.deck);
      if (consistency.length > 0) {
        errors.push({ url, reason: consistency.join("; ") });
        continue;
      }
      decks.push({ deck: parsed.deck, source: "bundled", url });
    } catch (e) {
      errors.push({
        url,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  decks.sort((a, b) => a.deck.title.localeCompare(b.deck.title, "ja"));
  return { decks, errors };
}

/**
 * Structural type shared by zod 3 (`ZodIssue`) and zod 4 (`$ZodIssue`).
 * Issue #288: v4 widens `path` to `PropertyKey[]`, so symbols are formatted
 * with `String()` instead of relying on `Array.join`.
 */
function formatZodIssue(issue: {
  message: string;
  path: readonly PropertyKey[];
}): string {
  const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "<root>";
  return `${path}: ${issue.message}`;
}

export interface ConsistencyIssue {
  message: string;
  scope: string;
}

export function validateDeckConsistency(deck: Deck): string[] {
  const issues: string[] = [];

  const lessonIds = new Set<string>();
  for (const lesson of deck.lessons) {
    if (lessonIds.has(lesson.lessonId)) {
      issues.push(`duplicate lessonId: ${lesson.lessonId}`);
    }
    lessonIds.add(lesson.lessonId);
  }

  const wordIds = new Set<string>();
  const meanings = new Set<string>();
  const terms = new Set<string>();

  for (const lesson of deck.lessons) {
    for (const word of lesson.words) {
      if (wordIds.has(word.wordId)) {
        issues.push(`duplicate wordId: ${word.wordId}`);
      }
      wordIds.add(word.wordId);

      if (meanings.has(word.meaning)) {
        issues.push(`duplicate meaning: ${word.meaning}`);
      }
      meanings.add(word.meaning);

      if (terms.has(word.term)) {
        issues.push(`duplicate term: ${word.term}`);
      }
      terms.add(word.term);
    }
  }

  const allWordIds = Array.from(wordIds);
  if (allWordIds.length < MIN_QUIZ_WORDS) {
    issues.push("deck must contain at least 4 words for quiz generation");
  }

  for (const lesson of deck.lessons) {
    const quizIds = new Set<string>();

    for (const quiz of lesson.quizzes ?? []) {
      if (quizIds.has(quiz.quizId)) {
        issues.push(
          `lesson ${lesson.lessonId}: duplicate quizId ${quiz.quizId}`,
        );
      }
      quizIds.add(quiz.quizId);

      if (!wordIds.has(quiz.wordId)) {
        issues.push(
          `lesson ${lesson.lessonId}: quiz ${quiz.quizId} references unknown wordId ${quiz.wordId}`,
        );
      }

      const answer = quiz.choices.find(
        (c) => c.choiceId === quiz.answerChoiceId,
      );
      if (!answer) {
        issues.push(
          `lesson ${lesson.lessonId}: quiz ${quiz.quizId} answerChoiceId ${quiz.answerChoiceId} not found in choices`,
        );
      }

      const choiceTexts = new Set<string>();
      const choiceIds = new Set<string>();
      for (const choice of quiz.choices) {
        if (choiceIds.has(choice.choiceId)) {
          issues.push(
            `lesson ${lesson.lessonId}: quiz ${quiz.quizId} duplicate choiceId ${choice.choiceId}`,
          );
        }
        choiceIds.add(choice.choiceId);

        if (choiceTexts.has(choice.text)) {
          issues.push(
            `lesson ${lesson.lessonId}: quiz ${quiz.quizId} duplicate choice text ${choice.text}`,
          );
        }
        choiceTexts.add(choice.text);
      }

      const target = wordById(deck, quiz.wordId);
      if (target && answer) {
        if (quiz.type === "choose-meaning" && answer.text !== target.meaning) {
          issues.push(
            `lesson ${lesson.lessonId}: quiz ${quiz.quizId} choose-meaning answer does not match word meaning`,
          );
        }
        if (quiz.type === "choose-term" && answer.text !== target.term) {
          issues.push(
            `lesson ${lesson.lessonId}: quiz ${quiz.quizId} choose-term answer does not match word term`,
          );
        }
        if (quiz.type === "fill-blank") {
          if (!quiz.prompt.includes("___")) {
            issues.push(
              `lesson ${lesson.lessonId}: quiz ${quiz.quizId} fill-blank prompt missing blank marker ___`,
            );
          }
          if (answer.text !== target.term) {
            issues.push(
              `lesson ${lesson.lessonId}: quiz ${quiz.quizId} fill-blank answer does not match word term`,
            );
          }
          const escaped = escapeRegExp(target.term);
          const occurrences = (
            quiz.prompt.match(new RegExp(escaped, "gi")) ?? []
          ).length;
          if (occurrences > 0) {
            issues.push(
              `lesson ${lesson.lessonId}: quiz ${quiz.quizId} fill-blank prompt still contains the answer term`,
            );
          }
        }
      }
    }
  }

  return issues;
}

export interface LessonWithDeck {
  deck: Deck;
  lesson: Lesson;
}

export function pickLesson(
  deck: Deck,
  lessonId: string,
): LessonWithDeck | undefined {
  const lesson = deck.lessons.find((l) => l.lessonId === lessonId);
  return lesson ? { deck, lesson } : undefined;
}

export function allWords(deck: Deck): Word[] {
  return deck.lessons.flatMap((l) => l.words);
}

export function allQuizzes(deck: Deck, lessonId?: string): Quiz[] {
  if (lessonId) {
    const lesson = deck.lessons.find((l) => l.lessonId === lessonId);
    return lesson ? (lesson.quizzes ?? []) : [];
  }
  return deck.lessons.flatMap((l) => l.quizzes ?? []);
}

export function wordById(deck: Deck, wordId: string): Word | undefined {
  return allWords(deck).find((w) => w.wordId === wordId);
}

export function generateQuizzesForLesson(deck: Deck, lessonId: string): Quiz[] {
  const lesson = deck.lessons.find((l) => l.lessonId === lessonId);
  if (!lesson) return [];

  // issue #193: レッスン JSON に quizzes がある場合も、出題されない語を自動生成で補完する。
  // 「5 語のレッスンなのにクイズは 3 問」を防ぎ、最低でも全語が 1 回は出るようにする。
  const explicit = lesson.quizzes ?? [];
  const covered = new Set(explicit.map((q) => q.wordId));
  // Issue #333: 意味が未設定の語は出題しない（「意味未設定」が正解・ダミー
  // 選択肢として出てしまうため）。意味を埋めた時点で自動生成の対象に戻る。
  const uncovered = lesson.words.filter(
    (w) => !covered.has(w.wordId) && hasRealMeaning(w.meaning),
  );
  if (uncovered.length === 0) return explicit;

  const pool = allWords(deck).filter((w) => hasRealMeaning(w.meaning));
  if (pool.length < MIN_QUIZ_WORDS) return explicit;

  const quizzes: Quiz[] = [...explicit];
  const usedDistractors = new Map<string, string[]>();
  // issue #202: 明示クイズがあるレッスンでは未カバー語 1 語につき 1 問だけ足す。
  // 以前は choose-meaning と fill-blank の 2 問を足していたため「5 語のレッスンで
  // クイズ 6 問 / 同じ語が 2 回出る」状態になっていた（問題数 ≠ 語数）。
  // quizzes が空のレッスン（＝全問自動生成）では、従来どおり 2 種類で出題する。
  const fillBlankForUncovered = explicit.length === 0;

  for (const word of uncovered) {
    quizzes.push(makeChooseMeaning(word, pool, usedDistractors, lessonId));

    if (!fillBlankForUncovered) continue;
    const fb = makeFillBlank(word, pool, lessonId);
    if (fb) quizzes.push(fb);
  }

  return quizzes;
}

function makeChooseMeaning(
  target: Word,
  pool: Word[],
  usedDistractors: Map<string, string[]>,
  lessonId: string,
): Quiz {
  const distractors = pickDistractors(target, pool, usedDistractors);
  const choices = shuffle([
    { choiceId: "c-ans", text: target.meaning },
    ...distractors.map((text, i) => ({ choiceId: `c-d${i + 1}`, text })),
  ]);
  const answer = choices.find((c) => c.text === target.meaning);
  if (!answer) throw new Error("answer choice not found");

  return {
    quizId: `gen:${lessonId}:${target.wordId}:cm`,
    type: "choose-meaning",
    wordId: target.wordId,
    prompt: target.term,
    choices,
    answerChoiceId: answer.choiceId,
  };
}

/** 日本語（ひらがな・カタカナ・漢字）を含むか */
export function containsJapanese(s: string): boolean {
  return /[\u3040-\u30ff\u4e00-\u9faf]/.test(s);
}

function makeFillBlank(
  target: Word,
  pool: Word[],
  lessonId: string,
): Quiz | undefined {
  const first = target.examples[0];
  if (!first) return undefined;
  const termLower = target.term.toLowerCase();
  const enLower = first.en.toLowerCase();
  if (!enLower.includes(termLower)) return undefined;
  const prompt = first.en.replace(
    new RegExp(`\\b${escapeRegExp(target.term)}\\b`, "i"),
    "___",
  );
  if (prompt === first.en) return undefined;

  // 空欄には英単語が入るので、誤答も英語の term から選ぶ (issue #78)
  const distractors = Array.from(
    new Set(
      pool
        .filter(
          (w) =>
            w.wordId !== target.wordId &&
            !containsJapanese(w.term) &&
            w.term.toLowerCase() !== termLower,
        )
        .map((w) => w.term),
    ),
  ).slice(0, 3);
  if (distractors.length < 3) return undefined;

  const choices = shuffle([
    { choiceId: "c-ans", text: target.term },
    ...distractors.map((text, i) => ({ choiceId: `c-d${i + 1}`, text })),
  ]);
  const answer = choices.find((c) => c.text === target.term);
  if (!answer) throw new Error("answer choice not found");

  return {
    quizId: `gen:${lessonId}:${target.wordId}:fb`,
    type: "fill-blank",
    wordId: target.wordId,
    prompt,
    choices,
    answerChoiceId: "c-ans",
  };
}

function pickDistractors(
  target: Word,
  pool: Word[],
  usedDistractors: Map<string, string[]>,
): string[] {
  const used = usedDistractors.get(target.wordId) ?? [];
  const candidates = pool
    .filter((w) => w.wordId !== target.wordId && hasRealMeaning(w.meaning))
    .map((w) => w.meaning)
    .filter((m) => m !== target.meaning && !used.includes(m));
  const unique = Array.from(new Set(candidates));
  const selected = unique.slice(0, 3);
  usedDistractors.set(target.wordId, [...used, ...selected]);
  return selected;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// HIGH-LEVEL LOADING API
// ---------------------------------------------------------------------------

/**
 * Read a deck JSON file from the local filesystem, validate against
 * Zod → consistency, and return a `LoadedDeck`.
 *
 * @param filePath  absolute or relative path to a deck JSON file
 * @param source    optional label for the source (defaults to the file name)
 * @throws          `ContentLoadError` on any validation failure
 */
export async function loadDeckFromFile(
  filePath: string,
  source?: string,
): Promise<LoadedDeck> {
  const label = source ?? filePath;

  let text: string;
  try {
    const { readFile } = await import("node:fs/promises");
    text = await readFile(filePath, "utf-8");
  } catch (e) {
    throw new ContentLoadError(
      `cannot read file "${filePath}": ${e instanceof Error ? e.message : String(e)}`,
      0,
      [],
    );
  }

  return parseDeckJson(text, label);
}

/**
 * Parse a deck JSON string through all validation layers.
 *
 * @param jsonString    raw JSON text
 * @param source        human-readable source label (file path, URL, etc.)
 * @throws              `ContentLoadError` on any validation failure
 */
export async function parseDeckJson(
  jsonString: string,
  source: string,
): Promise<LoadedDeck> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch (e) {
    const msg = e instanceof SyntaxError ? e.message : String(e);
    throw new ContentLoadError(`invalid JSON in "${source}": ${msg}`, 0, []);
  }

  // 層1 — Zod
  const zod = parseDeckSafe(parsed);
  if (!zod.ok) {
    const fields = zod.issues.map(formatZodIssue);
    throw new ContentLoadError(
      `Zod validation failed in "${source}":\n  ${fields.join("\n  ")}`,
      1,
      fields,
    );
  }

  // 層2 — 整合性
  const consistencyIssues = validateDeckConsistency(zod.deck);
  if (consistencyIssues.length > 0) {
    throw new ContentLoadError(
      `consistency check failed in "${source}":\n  ${consistencyIssues.join("\n  ")}`,
      2,
      consistencyIssues,
    );
  }

  return {
    deck: zod.deck,
    source: "bundled",
    url: source,
  };
}

/**
 * Structured error that carries the layer where validation failed and
 * individual issue messages for programmatic inspection.
 */
export class ContentLoadError extends Error {
  /**
   * @param message human-readable summary
   * @param layer   0 = I/O / JSON parse, 1 = Zod, 2 = consistency
   * @param issues  individual issue messages
   */
  constructor(
    message: string,
    public readonly layer: number,
    public readonly issues: string[],
  ) {
    super(message);
    this.name = "ContentLoadError";
  }
}
