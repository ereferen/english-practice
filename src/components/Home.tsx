import { useEffect, useState } from "react";
import type { AppState, Action } from "../app/types";
import type { StorageProvider } from "../storage/types";
import { systemClock } from "../domain/srs";
import { computeProgress, dailyGoalRate, streakDays } from "../domain/progress";
import { allWords } from "../content/loader";
import styles from "./Home.module.css";

interface Props {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  storage: StorageProvider;
}

export default function Home({ state, dispatch, storage }: Props) {
  const [due, setDue] = useState(0);
  // Issue #114: deck-by breakdown of due reviews ("どのデッキに何語溜まってるか")
  const [dueBreakdown, setDueBreakdown] = useState<
    { deckId: string; count: number }[]
  >([]);
  const [todayAnswered, setTodayAnswered] = useState(0);
  const [goal, setGoal] = useState(10);
  const [streak, setStreak] = useState(0);
  // Issue #341: 会話だけした日に「達成率0% / 連続学習日1日」が説明なく並んでいた。
  // 今日の会話の往復数を出し、回答数には含まれないことを同じカードで言う。
  const [todayConversationTurns, setTodayConversationTurns] = useState(0);
  // issue #20: 未承認の改善提案数（Self-Improve有効時のみバッジ表示）
  const [pendingProposals, setPendingProposals] = useState(0);
  // Issue #374: 読み込み完了前の初期値 0 が「本当に 0」に見えていた。完了までは「—」。
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const settings = await storage.loadSettings();
      const today = systemClock.today();
      const reviews = await storage.loadDueReviews(null, today);
      const count = await storage.countAnswersSince(`${today}T00:00:00.000Z`);
      // Issue #308: 「連続学習日」をセッションの startedAt だけで数えていたため、
      // 会話だけした日・クイズを途中で抜けた日（回答だけ残った日）が 0 日になり、
      // ダッシュボードの同じラベルと食い違っていた。回答日と会話日も母集団にする。
      const [sessions, answers, conversations] = await Promise.all([
        storage.listSessions(200),
        storage.listAnswersSince("1970-01-01T00:00:00.000Z"),
        storage.listConversationSessions(),
      ]);
      const dates = [
        ...sessions.map((s) => s.startedAt.slice(0, 10)),
        ...answers.map((a) => a.askedAt.slice(0, 10)),
        ...conversations.map((c) => c.updatedAt.slice(0, 10)),
      ];
      let proposals = 0;
      if (settings.selfImproveEnabled) {
        proposals = (await storage.listProposals("pending")).length;
      }
      if (!mounted) return;
      setPendingProposals(proposals);
      setDue(reviews.length);
      // Issue #82: remember which deck owns most due reviews so the card
      // can jump straight to it.
      const byDeck = new Map<string, number>();
      for (const r of reviews) {
        byDeck.set(r.deckId, (byDeck.get(r.deckId) ?? 0) + 1);
      }
      // Issue #114: keep the per-deck breakdown (sorted desc) so the card can
      // show which deck holds the most due words.
      setDueBreakdown(
        Array.from(byDeck.entries())
          .map(([deckId, count]) => ({ deckId, count }))
          .sort((a, b) => b.count - a.count),
      );
      setTodayAnswered(count);
      setTodayConversationTurns(
        conversations
          .filter((c) => c.updatedAt.slice(0, 10) === today)
          .reduce((sum, c) => sum + c.turns, 0),
      );
      setGoal(settings.dailyGoalWords);
      // Issue #308: ダッシュボードと同じ計算（streakDays）を使い、同じラベルで
      // 違う数字が出ないようにする。
      setStreak(streakDays(dates, today));
      setLoaded(true);
    })();
    return () => {
      mounted = false;
    };
  }, [storage]);

  const totalWords = state.decks.reduce(
    (acc, d) => acc + allWords(d).length,
    0,
  );
  const summary = computeProgress(
    totalWords,
    [],
    systemClock.today(),
    todayAnswered,
    goal,
  );

  // Issue #82/#114: the "今日の復習" card is the answer to "what next?" —
  // when reviews are due, clicking it starts the cross-deck review session
  // directly (previously it only jumped to the top due deck's detail page,
  // which left aki stuck at the lesson list). With nothing due it goes to
  // the deck list as before.
  const handleReviewShortcut = () => {
    if (due > 0) {
      dispatch({ type: "go", screen: { name: "review" } });
    } else {
      dispatch({ type: "go", screen: { name: "deckList" } });
    }
  };
  const topDeckTitle = (() => {
    const top = dueBreakdown[0];
    if (!top) return null;
    return state.decks.find((d) => d.deckId === top.deckId)?.title ?? null;
  })();

  // デスクトップ用クエスト（すべて実データから算出。推測値は出さない）
  const goalRate = dailyGoalRate(summary);
  const quests = [
    {
      key: "review",
      no: "01",
      title: "期限切れの語を復習する",
      text: !loaded
        ? "読み込み中…"
        : due > 0
          ? `${topDeckTitle ? `最多は「${topDeckTitle}」。` : ""}${due} 語が期限切れです。`
          : "今日の復習はありません。デッキを選んで新しい語へ。",
      value: !loaded ? "—" : due > 0 ? `${due} 語` : "",
      pct: !loaded ? 0 : due > 0 ? 0 : 100,
      done: loaded && due === 0,
      onClick: handleReviewShortcut,
    },
    {
      key: "goal",
      no: "02",
      title: "今日の目標をこなす",
      text: loaded
        ? `今日 ${summary.todayAnswered} / 目標 ${summary.dailyGoalWords} 回答`
        : "読み込み中…",
      value: loaded
        ? `${summary.todayAnswered} / ${summary.dailyGoalWords}`
        : "—",
      pct: Math.min(100, goalRate * 100),
      done: loaded && goalRate >= 1,
      onClick: () => dispatch({ type: "go", screen: { name: "deckList" } }),
    },
    {
      key: "talk",
      no: "03",
      title: "英会話を5往復する",
      text: !loaded
        ? "読み込み中…"
        : todayConversationTurns > 0
          ? `今日 ${todayConversationTurns} 往復（回答には数えません）`
          : "今日はまだ会話していません。",
      value: loaded ? `${todayConversationTurns} / 5` : "—",
      pct: Math.min(100, (todayConversationTurns / 5) * 100),
      done: loaded && todayConversationTurns >= 5,
      onClick: () => dispatch({ type: "go", screen: { name: "conversation" } }),
    },
  ];

  return (
    <div className={`container ${styles.home}`}>
      <section className={styles.rail}>
        <div className="card">
          <h1>English Practice</h1>
          <p>ローカルに学習・復習・進捗を保存する英語学習アプリ</p>
          {pendingProposals > 0 && (
            <button
              type="button"
              className="badge"
              title="保留中の改善提案があります — ダッシュボードで承認/却下できます"
              onClick={() =>
                dispatch({ type: "go", screen: { name: "dashboard" } })
              }
            >
              ✨ 新しい改善提案があります（{pendingProposals}）
            </button>
          )}
        </div>

        <div className="card">
          <div className={`card-grid stats-grid ${styles.stats}`}>
            <button
              type="button"
              className={styles.statButton}
              onClick={handleReviewShortcut}
              title={
                due > 0
                  ? "期限切れ語だけの復習セッションをすぐ開始"
                  : "本日の復習はありません — デッキ一覧へ"
              }
            >
              <div className="badge">今日の復習</div>
              <div className={styles.statValue}>
                {loaded ? `${due} 語` : "—"}
              </div>
              {/* Issue #108: name the number — SRS due cards vs. today's answers */}
              <div
                className={styles.statCaption}
                title="SRSで復習期限が来ている語の数"
              >
                復習期限中の語
              </div>
              {/* Issue #114: breakdown — which deck holds the due words */}
              {due > 0 && topDeckTitle && (
                <div
                  className={styles.statCaption}
                  data-testid="review-breakdown"
                >
                  押すと復習開始 — 最多: {topDeckTitle} {dueBreakdown[0]?.count}
                  語
                  {dueBreakdown.length > 1
                    ? ` ほか ${dueBreakdown.length - 1} デッキ`
                    : ""}
                </div>
              )}
            </button>
            <div>
              <div className="badge">目標達成率</div>
              <div className={styles.statValue}>
                {loaded ? `${Math.round(dailyGoalRate(summary) * 100)}%` : "—"}
              </div>
              {/* Issue #108: show the numerator/denominator so 100% has a meaning */}
              <div className={styles.statCaption}>
                {loaded
                  ? `今日 ${summary.todayAnswered} / 目標 ${summary.dailyGoalWords} 回答`
                  : "読み込み中…"}
              </div>
              {/* Issue #341: 会話は「学習日」に入るが「回答」には入らない。0% と
                  連続学習日が並ぶ理由を、同じカードの中で言い切る。 */}
              {todayConversationTurns > 0 && (
                <div
                  className={styles.statCaption}
                  data-testid="home-conversation-note"
                >
                  会話 {todayConversationTurns} 往復は回答に数えません
                </div>
              )}
            </div>
            <div>
              <div className="badge">連続学習日</div>
              <div className={styles.statValue}>
                {loaded ? `${streak} 日` : "—"}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* デスクトップ専用: 今日のクエスト。PC幅の余白を「次の一手」に変える。 */}
      <section className={styles.quests} aria-label="今日のクエスト">
        <div className={styles.questHead}>
          <h2>今日のクエスト</h2>
          <p>片付けると連続記録が伸びます。</p>
        </div>
        <div className={styles.questList}>
          {quests.map((q) => (
            <button
              key={q.key}
              type="button"
              className={`${styles.quest} ${q.done ? styles.questDone : ""}`}
              onClick={q.onClick}
            >
              {q.done && <span className={styles.clearTag}>CLEAR</span>}
              <span className={styles.questNo}>{q.no}</span>
              <span className={styles.questBody}>
                <span className={styles.questTitle}>{q.title}</span>
                <span className={styles.questText}>{q.text}</span>
                <span className={styles.questBar}>
                  <i style={{ width: `${q.pct}%` }} />
                </span>
              </span>
              <span className={styles.questVal}>{q.value}</span>
            </button>
          ))}
        </div>
      </section>

      <aside className={styles.side}>
        <div className="card">
          <div className={`menu-grid ${styles.menu}`}>
            <button
              className={`menu-item ${styles.menuButton}`}
              onClick={() =>
                dispatch({ type: "go", screen: { name: "deckList" } })
              }
            >
              デッキを選ぶ
            </button>
            <button
              className={`menu-item ${styles.menuButton}`}
              onClick={() =>
                dispatch({ type: "go", screen: { name: "dashboard" } })
              }
            >
              進捗ダッシュボード
            </button>
            <button
              className={`menu-item ${styles.menuButton}`}
              onClick={() =>
                dispatch({ type: "go", screen: { name: "conversation" } })
              }
            >
              英会話
            </button>
            <button
              className={`menu-item ${styles.menuButton}`}
              onClick={() =>
                dispatch({ type: "go", screen: { name: "settings" } })
              }
            >
              設定
            </button>
          </div>
        </div>

        {/* デスクトップ専用: デッキ別の復習待ち */}
        <div className={`card ${styles.deckCard}`}>
          <h3 className={styles.deckHead}>復習待ちのデッキ</h3>
          {dueBreakdown.length === 0 ? (
            <p className={styles.deckEmpty}>復習待ちはありません。</p>
          ) : (
            <ul className={styles.deckList}>
              {dueBreakdown.map(({ deckId, count }) => (
                <li key={deckId}>
                  <button
                    type="button"
                    className={styles.deckRow}
                    onClick={() =>
                      dispatch({
                        type: "go",
                        screen: { name: "deckHome", deckId },
                      })
                    }
                  >
                    <span className={styles.deckName}>
                      {state.decks.find((d) => d.deckId === deckId)?.title ??
                        deckId}
                    </span>
                    <span className={styles.deckCount}>{count}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
