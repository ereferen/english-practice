import { useEffect, useMemo, useRef, useState } from "react";
import type { AppState, Action } from "../app/types";
import type { StorageProvider } from "../storage/types";
import { buildReviewItems, type ReviewItem } from "../domain/review";
import { buildWrongAnswerFeedback } from "../domain/quizFeedback";
import { isCorrect, scoreRate, wrongWordIds, type AnswerRecord } from "../domain/session";
import { nextReviewState, systemClock } from "../domain/srs";
import { uuid } from "../domain/uuid";
import { allWords } from "../content/loader";
import type { Word } from "../content/schema";
import {
  handleFeedbackButtonKeyDown,
  useKeyboardShortcuts,
} from "../app/useKeyboardShortcuts";
import AnswerDetail from "./AnswerDetail";
import styles from "./QuizScreen.module.css";

interface Props {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  storage: StorageProvider;
  /** Issue #114: 指定時はそのデッキの期限切れ語のみでセッションを組む */
  deckId?: string;
}

/**
 * Issue #114: 「今日の復習」から直入する復習セッション。SRSで復習期限が
 * 来ている語だけをデッキ・レッスンの壁を越えて1問ずつ出題し、回答その
 * つど SRS 状態（saveReview）と AnswerEvent（recordAnswer）へ反映する。
 * 既存の Quiz→Result 導線と違い、完了はその場でサマリ表示する。
 */
export default function ReviewSession({
  state,
  dispatch,
  storage,
  deckId,
}: Props) {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [dueTotal, setDueTotal] = useState(0);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<AnswerRecord[]>([]);
  const [showFeedback, setShowFeedback] = useState(false);
  const [lastCorrect, setLastCorrect] = useState<boolean | null>(null);
  const [finished, setFinished] = useState(false);
  // Issue #204: 完了時点の残 due 語数。null = 集計中。
  const [remainingDue, setRemainingDue] = useState<number | null>(null);
  // Issue #204: 同日 2 周目を同じ画面で回すためのラウンド番号。
  const [round, setRound] = useState(1);
  const [startedAt, setStartedAt] = useState(() => new Date().toISOString());
  const askedAtRef = useRef<number>(Date.now());
  const [sessionId, setSessionId] = useState(() => uuid());
  // Issue #204: 完了時に残数を数える前に、回答の SRS 書き込みを待つ。
  const pendingWritesRef = useRef<Promise<unknown>[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const today = systemClock.today();
      const reviews = await storage.loadDueReviews(deckId ?? null, today);
      const settings = await storage.loadSettings();
      if (cancelled) return;
      const goal = settings.dailyGoalWords > 0 ? settings.dailyGoalWords : 10;
      setDueTotal(reviews.length);
      // Issue #258: 期限切れが目標より多くても、1セッションは目標語数で締める。
      // 残りは完了画面の「もう一周」から続けられる。
      setItems(buildReviewItems(state.decks, reviews.slice(0, goal)));
    })().catch(() => {
      if (!cancelled) setItems([]);
    });
    return () => {
      cancelled = true;
    };
    // decks are loaded once per screen mount by design (App fetches before render)
    // round: 「もう一周」で同じデッキ条件のまま期限語を読み直す
  }, [deckId, round]);

  useEffect(() => {
    askedAtRef.current = Date.now();
  }, [index]);

  const current = items?.[index];
  const isLast = items ? index === items.length - 1 : false;

  // Issue #210: 正解でも誤答でも、出題語の読み・意味・例文を出す。
  // クイズ画面（#182）と同じ情報量に揃える。
  const answerWord = useMemo(() => {
    if (!current) return undefined;
    const deck = state.decks.find((d) => d.deckId === current.deckId);
    return deck
      ? allWords(deck).find((w) => w.wordId === current.item.wordId)
      : undefined;
  }, [current, state.decks]);

  // Issue #221: 復習はデッキ横断なので、いま出ている語の出所を常に出す。
  const currentDeckTitle = useMemo(() => {
    if (!current) return undefined;
    return state.decks.find((d) => d.deckId === current.deckId)?.title;
  }, [current, state.decks]);

  // Issue #221: 完了時にどのデッキから何語出たかを出す（次にどこを強化するか決める）。
  // answers は items と同じ順で積まれるので、回答済みの items を数えれば内訳になる。
  const deckBreakdown = useMemo(() => {
    if (!items) return [];
    const counts = new Map<string, number>();
    for (const item of items.slice(0, answers.length)) {
      counts.set(item.deckId, (counts.get(item.deckId) ?? 0) + 1);
    }
    return [...counts.entries()].map(([deckId, count]) => ({
      deckId,
      count,
      title:
        state.decks.find((d) => d.deckId === deckId)?.title ?? "不明なデッキ",
    }));
  }, [items, answers.length, state.decks]);

  // deckId 指定（DeckHome 入口）ならそのデッキ詳細へ、横断セッションならホームへ戻る
  const goBack: Action = deckId
    ? { type: "go", screen: { name: "deckHome", deckId } }
    : { type: "go", screen: { name: "home" } };

  const handleChooseById = (choiceId: string | undefined) => {
    if (!current || !choiceId || showFeedback) return;
    const correct = isCorrect(current.item, choiceId);
    const latencyMs = Date.now() - askedAtRef.current;
    const record: AnswerRecord = {
      quizId: current.item.quizId,
      wordId: current.item.wordId,
      choiceId,
      correct,
      latencyMs,
    };
    setAnswers((prev) => [...prev, record]);
    setLastCorrect(correct);
    setShowFeedback(true);

    const write = (async () => {
      const settings = await storage.loadSettings();
      const existing = await storage.loadReview(
        current.deckId,
        current.item.wordId,
      );
      const updated = nextReviewState(
        existing,
        correct,
        systemClock,
        settings.srsParams,
      );
      await storage.saveReview({
        deckId: current.deckId,
        wordId: current.item.wordId,
        level: updated.level,
        lastResult: updated.lastResult,
        lastSeenAt: updated.lastSeenAt,
        dueAt: updated.dueAt,
        correctStreak: updated.correctStreak,
        wrongTotal: updated.wrongTotal,
      });
      await storage.recordAnswer({
        id: uuid(),
        sessionId,
        wordId: current.item.wordId,
        askedAt: new Date().toISOString(),
        correct,
        latencyMs,
      });
    })();
    pendingWritesRef.current.push(write);
    void write.catch(() => {});
  };

  const handleNext = () => {
    if (!current) return;
    if (isLast) {
      setFinished(true);
      const endedAt = new Date().toISOString();
      const rate = scoreRate([...answers]);
      void storage
        .startSession({
          id: sessionId,
          deckId: current.deckId,
          lessonId: "review",
          startedAt,
          endedAt,
          kind: "review",
          scoreRate: rate,
        })
        .catch(() => {});
    } else {
      setIndex((i) => i + 1);
      setShowFeedback(false);
      setLastCorrect(null);
    }
  };

  // Issue #204: 完了時点で「今日の復習があと何語か」を数える。SRS の同日 2 周目
  // （level 1 の間隔 0 日）を仕様として画面で説明し、そのまま回せるようにする。
  useEffect(() => {
    if (!finished) return;
    let cancelled = false;
    (async () => {
      await Promise.allSettled(pendingWritesRef.current);
      const reviews = await storage.loadDueReviews(
        deckId ?? null,
        systemClock.today(),
      );
      if (cancelled) return;
      setRemainingDue(buildReviewItems(state.decks, reviews).length);
    })().catch(() => {
      if (!cancelled) setRemainingDue(0);
    });
    return () => {
      cancelled = true;
    };
  }, [finished, deckId]);

  // Issue #263: 復習完了でも「どの語を落としたか」を出す。クイズ完了
  // (ResultScreen) には誤答カードがあるのに復習だけ白紙で、いちばん見たい
  // 弱点情報が消えていた。語はデッキ横断で引く（復習はデッキをまたぐ）。
  const wrongWords = useMemo(() => {
    const ids = wrongWordIds(answers);
    if (ids.length === 0) return [] as { word: Word; deckTitle: string }[];
    const found = new Map<string, { word: Word; deckTitle: string }>();
    for (const deck of state.decks) {
      for (const word of allWords(deck)) {
        if (ids.includes(word.wordId) && !found.has(word.wordId)) {
          found.set(word.wordId, { word, deckTitle: deck.title });
        }
      }
    }
    return ids
      .map((id) => found.get(id))
      .filter(
        (entry): entry is { word: Word; deckTitle: string } => Boolean(entry),
      );
  }, [answers, state.decks]);

  const handleRestart = () => {
    pendingWritesRef.current = [];
    setItems(null);
    setAnswers([]);
    setIndex(0);
    setShowFeedback(false);
    setLastCorrect(null);
    setRemainingDue(null);
    setFinished(false);
    setSessionId(uuid());
    setStartedAt(new Date().toISOString());
    setRound((r) => r + 1);
  };

  const goHome: Action = { type: "go", screen: { name: "home" } };

  // Issue #334: 復習の最終問も同じ。答え合わせが出たら「次へ / 完了する」へ
  // フォーカスを移し、Enter / Space で必ず進めるようにする。
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!showFeedback) return;
    nextButtonRef.current?.focus({ preventScroll: true });
  }, [showFeedback, index]);

  useKeyboardShortcuts({
    "1": () => handleChooseById(current?.item.choices[0]?.choiceId),
    "2": () => handleChooseById(current?.item.choices[1]?.choiceId),
    "3": () => handleChooseById(current?.item.choices[2]?.choiceId),
    "4": () => handleChooseById(current?.item.choices[3]?.choiceId),
    Enter: () => (showFeedback ? handleNext() : undefined),
    ArrowRight: () => (showFeedback ? handleNext() : undefined),
    Escape: () => dispatch(goBack),
  });

  if (!items) {
    return (
      <div className="container">
        <div className="card">
          <p aria-live="polite">復習語を準備中です…</p>
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="container">
        <div className="card">
          <h2>復習する語はありません</h2>
          <p>
            {dueTotal > 0
              ? "復習期限の語が見つかりましたが、デッキの語と対応づけできませんでした。デッキ一覧から学習を始めましょう。"
              : "今日の復習はすべて終わっています。お疲れさまでした！"}
          </p>
          <button
            className="primary"
            onClick={() =>
              dispatch({ type: "go", screen: { name: "deckList" } })
            }
          >
            デッキ一覧へ
          </button>
        </div>
      </div>
    );
  }

  if (finished) {
    const rate = scoreRate(answers);
    const correctCount = answers.filter((a) => a.correct).length;
    return (
      <div className="container">
        <div className="nav-header">
          <h2>復習セッション完了</h2>
        </div>
        <div className="card">
          <p className="stat-value" data-testid="review-score">
            {Math.round(rate * 100)}%
          </p>
          <p>
            {answers.length} 語中 {correctCount} 語正解
          </p>
          {/* Issue #221: デッキ横断セッションで「どこから何語出たか」を残す。
              1デッキだけのときは冗長なので出さない。 */}
          {deckBreakdown.length > 1 && (
            <p
              className={styles.sessionInfo}
              data-testid="review-deck-breakdown"
            >
              内訳:{" "}
              {deckBreakdown.map((d) => `${d.title} ${d.count}`).join(" / ")}
            </p>
          )}
          {remainingDue === null ? (
            <p aria-live="polite">今日の残りを確認しています…</p>
          ) : remainingDue > 0 ? (
            <p data-testid="review-remaining-note" aria-live="polite">
              今日の復習はあと {remainingDue} 語。もう一周すると今日は終わりです
              （1
              回正解した語は同じ日にもう一度出て、翌日以降に間隔が伸びます）。
            </p>
          ) : (
            <p data-testid="review-remaining-note" aria-live="polite">
              今日の復習はすべて完了しました。お疲れさまでした！
            </p>
          )}
          {/* Issue #263: 完了画面で「どの語を落としたか」まで見せる。 */}
          {wrongWords.length > 0 && (
            <section data-testid="review-wrong-words">
              <h3>誤答した {wrongWords.length} 語</h3>
              <ul className="wrong-words-grid">
                {wrongWords.map(({ word, deckTitle }) => (
                  <li key={word.wordId} className="wrong-word">
                    <div className="wrong-word-head">
                      <strong>{word.term}</strong>
                      <span className={styles.wrongWordReading}>
                        （{word.reading}）
                      </span>
                      {word.ipa && (
                        <span className={styles.wrongWordIpa}>{word.ipa}</span>
                      )}
                      <span className="wrong-word-meaning">{word.meaning}</span>
                    </div>
                    {word.examples[0] && (
                      <div className={styles.answerExample}>
                        <div>{word.examples[0].en}</div>
                        {word.examples[0].ja && (
                          <div className={styles.answerExampleJa}>
                            {word.examples[0].ja}
                          </div>
                        )}
                      </div>
                    )}
                    {state.decks.length > 1 && (
                      <p className={styles.wrongWordSource}>出題元: {deckTitle}</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="menu-grid">
            {remainingDue !== null && remainingDue > 0 && (
              <button
                className="menu-item primary"
                data-testid="review-again"
                onClick={handleRestart}
              >
                もう一周（{remainingDue} 語）
              </button>
            )}
            <button className="menu-item" onClick={() => dispatch(goHome)}>
              ホームへ
            </button>
            <button
              className="menu-item"
              onClick={() =>
                dispatch({ type: "go", screen: { name: "dashboard" } })
              }
            >
              進捗ダッシュボード
            </button>
            {deckId && (
              <button className="menu-item" onClick={() => dispatch(goBack)}>
                デッキへ
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const item = current?.item;
  // Issue #257: 選んだ選択肢を踏まえた一文を出す（固定解説の誤指名を防ぐ）。
  const wrongFeedback =
    showFeedback && !lastCorrect && item
      ? buildWrongAnswerFeedback(item, answers[answers.length - 1]?.choiceId)
      : undefined;
  if (!item) {
    return (
      <div className="container">
        <div className="card">
          <p>復習語の表示に失敗しました。ホームからやり直してください。</p>
          <button
            className="primary"
            onClick={() => dispatch({ type: "go", screen: { name: "home" } })}
          >
            ホームへ戻る
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="container">
      <div className="nav-header">
        <h2>
          復習セッション{" "}
          {round > 1 && <span className="badge">{round}周目</span>}{" "}
          {currentDeckTitle && (
            <span
              className={styles.deckBadge}
              title={`出題元: ${currentDeckTitle}`}
              data-testid="review-deck-badge"
            >
              {currentDeckTitle}
            </span>
          )}{" "}
          <span className={styles.progressCount}>
            ({index + 1}/{items.length})
          </span>
          {/* Issue #258: 期限切れが目標より多いとき、どこまでが今日の分かを示す */}
          {dueTotal > items.length && (
            <span className={styles.sessionInfo} data-testid="review-goal-note">
              {" "}
              今日は {items.length} 語まで（期限 {dueTotal} 語）
            </span>
          )}
        </h2>
        <button className="ghost" onClick={() => dispatch(goBack)}>
          やめる
        </button>
      </div>

      <div className="card">
        <p className={`quiz-prompt ${styles.prompt}`}>{item.prompt}</p>
        <div className="choice-grid">
          {item.choices.map((choice, idx) => {
            const isAnswer =
              showFeedback && choice.choiceId === item.answerChoiceId;
            const isWrongPick =
              showFeedback &&
              lastCorrect === false &&
              choice.choiceId === answers[answers.length - 1]?.choiceId;
            return (
              <button
                key={choice.choiceId}
                disabled={showFeedback}
                onClick={() => handleChooseById(choice.choiceId)}
                aria-label={`選択肢 ${idx + 1}: ${choice.text}`}
                aria-current={isAnswer ? "true" : undefined}
                className={[
                  "menu-item",
                  isAnswer ? "choice-correct" : "",
                  isWrongPick ? "choice-wrong" : "",
                  isAnswer ? styles.choiceCorrect : "",
                  isWrongPick ? styles.choiceWrong : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <span className="choice-marker" aria-hidden="true">
                  {isAnswer ? "✓" : isWrongPick ? "✗" : idx + 1}
                </span>
                {choice.text}
              </button>
            );
          })}
        </div>
        {/* Issue #212: クイズと同じキー操作の案内。動くのに教えていなかった */}
        <p className={styles.keyHint}>
          1 - 4 キーでも選べます（? でショートカット一覧）
        </p>
      </div>

      {showFeedback && (
        <div className="card">
          <p className={lastCorrect ? "correct" : "wrong"} aria-live="polite">
            {lastCorrect ? "○ 正解" : "× 不正解"}
          </p>
          {wrongFeedback?.selectedLine && (
            <p data-testid="wrong-pick">{wrongFeedback.selectedLine}</p>
          )}
          {wrongFeedback?.explanation && <p>{wrongFeedback.explanation}</p>}
          {/* Issue #210: 正解時も語・読み・意味・例文を出す。explanation が
              無い語でも例文でフォールバックされる。 */}
          {answerWord && <AnswerDetail word={answerWord} />}
          <button
            className={`primary ${styles.nextButton}`}
            onClick={handleNext}
            onKeyDown={(e) =>
              handleFeedbackButtonKeyDown(e, {
                onNext: handleNext,
                onAbort: () => dispatch(goBack),
              })
            }
            ref={nextButtonRef}
          >
            {isLast ? "完了する" : "次へ"}
          </button>
        </div>
      )}
    </div>
  );
}
