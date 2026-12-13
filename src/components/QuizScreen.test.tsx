import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AppState } from "../app/types";
import type { StorageProvider } from "../storage/types";
import { fixtureWords } from "../app/fixtures";
import type { Deck } from "../content/schema";
import QuizScreen from "./QuizScreen";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStorageMock(): StorageProvider {
  const noop = vi.fn(async () => undefined);
  return {
    loadSettings: vi.fn(async () => ({ llmProviders: [] })),
    saveSettings: noop,
    loadReview: vi.fn(async () => undefined),
    saveReview: noop,
    loadDueReviews: vi.fn(async () => []),
    loadWeakWords: vi.fn(async () => []),
    startSession: noop,
    endSession: noop,
    listSessions: vi.fn(async () => []),
    recordAnswer: noop,
    countAnswersSince: vi.fn(async () => 0),
    listAnswersSince: vi.fn(async () => []),
    saveGeneratedQuiz: noop,
    listGeneratedQuizzes: vi.fn(async () => []),
    deleteGeneratedQuiz: noop,
    saveUserDeck: noop,
    listUserDecks: vi.fn(async () => []),
    deleteUserDeck: noop,
    saveImprovementAction: noop,
    listImprovementActions: vi.fn(async () => []),
  } as unknown as StorageProvider;
}

/** Deck with no authored quizzes → loader auto-generates choose-meaning
    quizzes from the words (needs >= 4 words in the pool). */
function makeTestDeck(): Deck {
  return {
    $schema: "",
    schemaVersion: "1.0",
    deckId: "test-deck",
    level: "beginner",
    title: "Test Deck",
    description: "A test deck",
    lessons: [
      {
        lessonId: "lesson-1",
        title: "Lesson 1",
        words: fixtureWords.slice(0, 6),
        quizzes: [],
      },
    ],
  };
}

function makeState(deck: Deck): AppState {
  return {
    screen: {
      name: "quiz",
      deckId: deck.deckId,
      lessonId: deck.lessons[0].lessonId,
    },
    decks: [deck],
    selectedDeckId: null,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("QuizScreen", () => {
  it("marks the answer choice with the choice-correct feedback class (issue #94 gold-flash hook)", async () => {
    const deck = makeTestDeck();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    const buttons = screen.getAllByRole("button", { name: /選択肢/ });
    // Click the first choice; whichever way it scores, feedback appears.
    await userEvent.click(buttons[0]);
    expect(await screen.findByText(/[○×] (正解|不正解)/)).toBeTruthy();
    // The correct answer always carries the choice-correct class, which is
    // the element the #94 gold-flash keyframe animates.
    const marked = document.querySelectorAll(".choice-correct");
    expect(marked.length).toBe(1);
  });

  // Issue #182: フラッシュカード裏面には出る例文・ノートが、クイズの答え合わせ
  // 後には出ていなかった。解答後に出題語の例文が1つ出ることを固定する。
  it("shows the answered word's example sentence after choosing (#182)", async () => {
    const deck = makeTestDeck();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    const buttons = screen.getAllByRole("button", { name: /選択肢/ });
    await userEvent.click(buttons[0]);
    await screen.findByText(/[○×] (正解|不正解)/);
    const shownExample = deck.lessons[0].words.some(
      (w) => screen.queryByText(w.examples[0].en) !== null,
    );
    expect(shownExample).toBe(true);
  });

  // Issue #246: 答え合わせでも発音を鳴らせる（jsdom は音声非対応なので 🔇 + 案内）。
  it("offers a speak button on the answer detail (#246)", async () => {
    const deck = makeTestDeck();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    const buttons = screen.getAllByRole("button", { name: /選択肢/ });
    await userEvent.click(buttons[0]);
    await screen.findByText(/[○×] (正解|不正解)/);

    const speak = screen.getByTestId("answer-speak");
    expect(speak.textContent).toContain("🔇");
    expect(speak.getAttribute("aria-label")).toMatch(/の発音を再生$/);

    await userEvent.click(speak);
    expect(
      screen.getByText("このブラウザは音声未対応です（TTSボイスがありません）"),
    ).toBeTruthy();
  });

  // Issue #142: 1-4 キーで選べることは画面のどこにも書かれておらず、
  // 知らないと存在しないのと同じだった。
  it("shows the 1-4 key hint next to the choices (#142)", async () => {
    const deck = makeTestDeck();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    expect(await screen.findByText(/1 - 4 キーでも選べます/)).toBeTruthy();
  });

  // Issue #107: any throw in the generation-prep pipeline (e.g. the old
  // unindexed wrongTotal query) used to leave the spinner running forever.
  it("leaves the loading state with an error when loadWeakWords rejects (#107)", async () => {
    const deck = makeTestDeck();
    const storage = makeStorageMock();
    (storage.loadSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      llmApiEndpoint: "http://localhost:11434/v1",
      llmModel: "test",
      llmApiKey: "",
      llmFallbackApiEndpoint: "",
    });
    storage.loadWeakWords = vi.fn(async () => {
      throw new Error("SchemaError: KeyPath wrongTotal is not indexed");
    });
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={storage}
        deckId="test-deck"
        lessonId="lesson-1"
        gen="llm-wrong-focus"
      />,
    );
    expect(await screen.findByText("生成に失敗しました")).toBeTruthy();
    expect(screen.getByText(/wrongTotal/)).toBeTruthy();
    // Recovery path: link into Settings (issue #107 expectation 2)
    expect(screen.getByRole("button", { name: "設定を開く" })).toBeTruthy();
  });

  // Issue #381: 失敗画面が「もう一度試行してください」と言うのに再試行ボタンが
  // 無く、設定が正常でも「設定を開く」へ飛ばされていた。その場でやり直せること。
  it("retries the same generation from the failure card (#381)", async () => {
    const deck = makeTestDeck();
    const storage = makeStorageMock();
    (storage.loadSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      llmApiEndpoint: "http://localhost:11434/v1",
      llmModel: "test",
      llmApiKey: "",
      llmFallbackApiEndpoint: "",
    });
    const loadWeakWords = vi.fn(async () => {
      throw new Error("LLM応答からJSONを解析できませんでした。");
    });
    storage.loadWeakWords = loadWeakWords;
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={storage}
        deckId="test-deck"
        lessonId="lesson-1"
        gen="llm-wrong-focus"
      />,
    );
    expect(await screen.findByText("生成に失敗しました")).toBeTruthy();
    expect(loadWeakWords).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "再試行" }));

    await waitFor(() => expect(loadWeakWords).toHaveBeenCalledTimes(2));
    // 戻る / 設定を開く は残す（行き止まりにしない）
    expect(await screen.findByText("生成に失敗しました")).toBeTruthy();
    expect(screen.getByRole("button", { name: "設定を開く" })).toBeTruthy();
  });

  it("shows the not-configured error instead of a spinner when LLM is unset (#107)", async () => {
    const deck = makeTestDeck();
    const storage = makeStorageMock();
    (storage.loadSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      llmApiEndpoint: "",
      llmModel: "",
      llmApiKey: "",
      llmFallbackApiEndpoint: "",
    });
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={storage}
        deckId="test-deck"
        lessonId="lesson-1"
        gen="llm-wrong-focus"
      />,
    );
    expect(await screen.findByText(/LLMが設定されていません/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "設定を開く" })).toBeTruthy();
  });

  // Issue #116: zero weak words is a normal empty state — neutral heading,
  // no "生成に失敗しました" face, no 設定を開く CTA.
  it("shows a neutral empty card (not a failure) when no weak words exist (#116)", async () => {
    const deck = makeTestDeck();
    const storage = makeStorageMock();
    (storage.loadSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      llmApiEndpoint: "https://api.example.com/v1",
      llmModel: "test",
      llmApiKey: "",
      llmFallbackApiEndpoint: "",
    });
    // loadWeakWords defaults to [] → no weak words in this lesson
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={storage}
        deckId="test-deck"
        lessonId="lesson-1"
        gen="llm-wrong-focus"
      />,
    );
    expect(await screen.findByText("まだ苦手語はありません")).toBeTruthy();
    expect(
      screen.getByText(/苦手語（誤答2回以上）はまだありません/),
    ).toBeTruthy();
    expect(screen.queryByText("生成に失敗しました")).toBeNull();
    expect(screen.queryByRole("button", { name: "設定を開く" })).toBeNull();
  });

  // Issue #134: < 4 words used to be a dead end ("クイズがありません" + 戻る).
  it("empty-quiz screen explains the 4-word rule and points at LLM generation (#134)", () => {
    const deck = makeTestDeck();
    deck.lessons[0].words = fixtureWords.slice(0, 3); // too few for a quiz
    const { container } = render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    expect(screen.getByText("クイズがありません")).toBeTruthy();
    expect(screen.getByText(/クイズには4語以上必要です/)).toBeTruthy();
    expect(screen.getByText(/このレッスンは現在\s*3\s*語です/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /デッキ画面で補充問題を生成する/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "戻る" })).toBeTruthy();
    expect(container.textContent).toContain("LLMで補充問題を生成");
  });

  it("補充問題を生成する CTA returns to the deck screen (#134)", async () => {
    const deck = makeTestDeck();
    deck.lessons[0].words = fixtureWords.slice(0, 3);
    const dispatch = vi.fn();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /デッキ画面で補充問題を生成する/ }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: { name: "deckHome", deckId: "test-deck" },
    });
  });

  // Issue #132: 進捗 must not throw the quiz session away.
  it("進捗 opens an in-session panel instead of navigating away (#132)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    await userEvent.click(screen.getByTestId("quiz-progress-button"));
    expect(screen.getByText("このセッションの進み具合")).toBeTruthy();
    expect(containerText(/クイズ 1\//)).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("学習の記録を開く warns before discarding, then navigates on confirm (#132)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );
    await userEvent.click(screen.getByTestId("quiz-progress-button"));
    await userEvent.click(screen.getByTestId("quiz-open-record"));
    expect(screen.getByText(/このクイズは閉じます/)).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "それでも記録を見る" }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: { name: "progress" },
    });
  });

  // Issue #194: 誤答語だけのやり直しは、対象語の問題だけを出題する。
  // Issue #228: 1 語 = 1 問に揃えたので、出題数は対象語数と同じ。
  it("limits the session to focusWordIds and announces the retry (#194)", async () => {
    const deck = makeTestDeck();
    const focusWordIds = [fixtureWords[0].wordId, fixtureWords[1].wordId];
    const expected = focusWordIds.length;
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={vi.fn()}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
        focusWordIds={focusWordIds}
      />,
    );
    expect(
      await screen.findByText(/誤答した語（2 語）だけをやり直しています/),
    ).toBeTruthy();
    expect(screen.getByText(`(1/${expected})`)).toBeTruthy();
    // 出題されるプロンプトは対象語のものだけ（choose-meaning = 語 / fill-blank = 例文の空欄化）
    const focusPrompts = new Set<string>();
    for (const w of deck.lessons[0].words.filter((w) =>
      focusWordIds.includes(w.wordId),
    )) {
      focusPrompts.add(w.term);
      focusPrompts.add(
        w.examples[0].en.replace(new RegExp(`\\b${w.term}\\b`, "i"), "___"),
      );
    }
    const prompt = document.querySelector(".quiz-prompt")?.textContent ?? "";
    expect(focusPrompts.has(prompt)).toBe(true);
  });

  // Issue #334: 最終問だけ Enter で「結果を見る」に進めなかった
  // （マウスでクリックすれば進むので、キーボードだけで回すと最後で止まる）。
  it("finishes the session with Enter on the last question (#334)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    const user = userEvent.setup();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
      />,
    );

    for (let i = 0; i < 20; i++) {
      await user.keyboard("1");
      await user.keyboard("{Enter}");
      if (
        dispatch.mock.calls.some(([action]) => action.type === "finishQuiz")
      ) {
        break;
      }
    }

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "finishQuiz" }),
    );
  });

  // Issue #334: 答え合わせが出たら「次へ / 結果を見る」へフォーカスを移す。
  // グローバルの Enter ショートカットはボタンにフォーカスがあると発火しない
  // ので、フォーカス移動そのものをブラウザ標準の Enter で進む保証にする。
  it("focuses the result button on the last question so Enter finishes the session (#334)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    const user = userEvent.setup();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
        focusWordIds={[fixtureWords[0].wordId]}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /^選択肢 1:/ }),
    );

    const result = screen.getByRole("button", { name: "結果を見る" });
    expect(document.activeElement).toBe(result);

    await user.keyboard("{Enter}");
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "finishQuiz" }),
    );
  });

  // Issue #334 の差し戻し: フォーカスを移した「次へ」ボタンにフォーカスがあると
  // window のショートカットは届かない（isEditableTarget が BUTTON を除外）。
  // → で進む・Esc で中断、という既存のキーボード操作をボタン側で受ける。
  it("advances with ArrowRight while the next button has focus (#334)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    const user = userEvent.setup();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
        focusWordIds={[fixtureWords[0].wordId]}
      />,
    );

    await user.keyboard("1");

    const result = screen.getByRole("button", { name: "結果を見る" });
    expect(document.activeElement).toBe(result);

    await user.keyboard("{ArrowRight}");
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "finishQuiz" }),
    );
  });

  it("aborts with Escape while the next button has focus (#334)", async () => {
    const deck = makeTestDeck();
    const dispatch = vi.fn();
    const user = userEvent.setup();
    render(
      <QuizScreen
        state={makeState(deck)}
        dispatch={dispatch}
        storage={makeStorageMock()}
        deckId="test-deck"
        lessonId="lesson-1"
        focusWordIds={[fixtureWords[0].wordId]}
      />,
    );

    await user.keyboard("1");
    const next = screen.getByRole("button", { name: /次へ|結果を見る/ });
    expect(document.activeElement).toBe(next);

    await user.keyboard("{Escape}");
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: { name: "deckHome", deckId: "test-deck" },
    });
  });
});

/** Text search over the whole rendered document (helpers above use screen). */
function containerText(pattern: RegExp): boolean {
  return pattern.test(document.body.textContent ?? "");
}
