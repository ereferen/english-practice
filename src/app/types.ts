import type { Deck } from "../content/schema";
import type { AnswerRecord } from "../domain/session";

export interface QuizResult {
  quizId: string;
  wordId: string;
  correct: boolean;
}

export interface SessionSummary {
  askedCount: number;
  correctCount: number;
  answeredAt: string;
  /**
   * Issue #267: どのデッキのセッションか。自己ベストはデッキ単位で比べる。
   * 旧データ（この項目が無い記録）は帰属不明なので比較対象から外す。
   */
  deckId?: string;
}

export interface LearnedWordEntry {
  deckId: string;
  wordId: string;
  learnedAt: string;
}

export interface ProgressSnapshot {
  learnedWords: LearnedWordEntry[];
  sessions: SessionSummary[];
  version: number;
}

export type Screen =
  | { name: "home" }
  | { name: "deckList" }
  /**
   * Issue #344: 英会話の「デッキを見る」から、追加した語のカードまで移動する。
   * focusWordId があれば DeckHome がその語を強調してスクロールする。
   */
  | { name: "deckHome"; deckId: string; focusWordId?: string }
  | { name: "flash"; deckId: string; lessonId: string; focusWordIds?: string[] }
  | {
      name: "quiz";
      deckId: string;
      lessonId: string;
      /** LLM生成クイズモード (issue #15)。未指定なら静的クイズ */
      gen?: "llm-supplement" | "llm-wrong-focus";
      /** Issue #194: 誤答語だけをやり直すときの対象語（未指定なら全語） */
      focusWordIds?: string[];
    }
  | {
      name: "result";
      deckId: string;
      lessonId: string;
      answers: AnswerRecord[];
      /** Issue #105: wall-clock session start (ISO) from QuizScreen. */
      startedAt?: string;
    }
  | { name: "progress" }
  /** Issue #114: 期限切れ語横断の復習セッション（deckId 指定ならそのデッキのみ） */
  | { name: "review"; deckId?: string }
  | { name: "dashboard" }
  | { name: "settings" }
  | { name: "conversation" };

export interface AppState {
  screen: Screen;
  decks: Deck[];
  selectedDeckId: string | null;
}

export type Action =
  | { type: "go"; screen: Screen }
  | { type: "setDecks"; decks: Deck[] }
  | { type: "startLesson"; deckId: string; lessonId: string }
  | {
      type: "startGeneratedQuiz";
      deckId: string;
      lessonId: string;
      gen: "llm-supplement" | "llm-wrong-focus";
    }
  | {
      type: "finishQuiz";
      deckId: string;
      lessonId: string;
      answers: AnswerRecord[];
      /** Issue #105: ISO timestamp when the quiz session began. */
      startedAt?: string;
    };

export const initialState: AppState = {
  screen: { name: "home" },
  decks: [],
  selectedDeckId: null,
};

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "go":
      return { ...state, screen: action.screen };
    case "setDecks":
      return { ...state, decks: action.decks };
    case "startLesson":
      return {
        ...state,
        selectedDeckId: action.deckId,
        screen: {
          name: "flash",
          deckId: action.deckId,
          lessonId: action.lessonId,
        },
      };
    case "startGeneratedQuiz":
      return {
        ...state,
        selectedDeckId: action.deckId,
        screen: {
          name: "quiz",
          deckId: action.deckId,
          lessonId: action.lessonId,
          gen: action.gen,
        },
      };
    case "finishQuiz":
      return {
        ...state,
        screen: {
          name: "result",
          deckId: action.deckId,
          lessonId: action.lessonId,
          answers: action.answers,
          startedAt: action.startedAt,
        },
      };
    default:
      return state;
  }
}
