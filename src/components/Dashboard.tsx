import { useEffect, useState } from "react";
import type { AppState, Action } from "../app/types";
import type {
  ImprovementAction,
  ProposalRecord,
  StorageProvider,
  SessionRecord,
  ConversationSessionMeta,
} from "../storage/types";
import { CONVERSATION_TOPICS } from "../domain/conversation";
import { countWordsByOwnership } from "../domain/wordCounts";
import { isAbortedSession } from "../domain/session";
import {
  LLM_REQUIRED_TOOLTIP,
  llmReadiness,
  providersFromSettings,
} from "../domain/llm";
import {
  isLowSample,
  lastNDates,
  mondayWeekdayIndex,
  monthBreakDates,
  streakDays,
  studyDateSet,
} from "../domain/progress";
import {
  analyzeWeaknessWithLlm,
  buildWeaknessInput,
} from "../domain/weaknessAnalysis";
import type { WeaknessReport } from "../domain/weaknessAnalysis";
import {
  buildSrsOptimizationInput,
  proposeSrsParamsWithLlm,
  proposalToParams,
  isNoopProposal,
  SRS_OPTIMIZATION_MIN_ANSWERS,
} from "../domain/srsOptimization";
import {
  decideProposal,
  makeSrsApplyRecord,
  makeSrsProposalRecord,
  resolveSrsRollback,
  srsProposalFromRecord,
} from "../domain/improvements";
import type { SrsProposal } from "../domain/srsOptimization";
import styles from "./Dashboard.module.css";

interface Props {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  storage: StorageProvider;
}

const STRENGTH_LABEL: Record<
  WeaknessReport["categories"][number]["strength"],
  string
> = {
  weak: "苦手",
  average: "普通",
  strong: "得意",
};

function daysAgoDate(today: Date, days: number): string {
  const d = new Date(today);
  d.setDate(d.getDate() - days);
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

// 復習セッションは lessonId が "review" 固定でデッキのレッスンに一致しないため、
// lessonId の生値を出さずにセッション種別の日本語ラベルへ落とす。
function sessionKindLabel(kind: SessionRecord["kind"]): string {
  switch (kind) {
    case "review":
      return "復習";
    case "quiz":
      return "クイズ";
    case "learn":
      return "学習";
  }
}

export default function Dashboard({ state, dispatch, storage }: Props) {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [report, setReport] = useState<WeaknessReport | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  // issue #17/#20: SRS最適化提案は永続化（pending提案としてリロード後も残る）
  const [pendingSrs, setPendingSrs] = useState<ProposalRecord | null>(null);
  const [srsOptimizing, setSrsOptimizing] = useState(false);
  const [srsError, setSrsError] = useState<string | null>(null);
  const [srsApplied, setSrsApplied] = useState(false);
  // issue #20: 改善アクションの履歴（承認→適用→ロールバックの監査ログ）
  const [improvements, setImprovements] = useState<ImprovementAction[]>([]);
  // issue #20: Self-Improveが設定でオフなら提案UIを出さない（デフォルト=オフ）
  const [selfImproveEnabled, setSelfImproveEnabled] = useState(false);
  // Issue #209: 英会話と同じ判定。未設定・未検証のまま「今すぐ分析」を押して
  // エラー画面に飛ぶのを防ぐ。
  const [llmReady, setLlmReady] = useState(false);
  // issue #177: 直近30日の回答数（低サンプル判定）と今週（直近7日）の学習量
  const [recentAnswers, setRecentAnswers] = useState<number | null>(null);
  // issue #205: 正答率の分母・分子（直近30日の回答数と正解数）
  const [periodStats, setPeriodStats] = useState({ total: 0, correct: 0 });
  const [weekAnswers, setWeekAnswers] = useState(0);
  const [weekStudyDays, setWeekStudyDays] = useState(0);
  // issue #177: 直近30日の学習日（カレンダー表示用）
  const [studyDates, setStudyDates] = useState<string[]>([]);
  // Issue #299: 会話は conversationSessions という別テーブルに保存されるため、
  // クイズ／復習だけを見ているダッシュボードでは 0 回 0 日になっていた。
  const [conversationSessions, setConversationSessions] = useState<
    ConversationSessionMeta[]
  >([]);
  // Issue #374: 集計値の初期 state が 0 のため、Dexie 読み込み完了前の「未取得」と
  // 「本当に 0」が見分けられず、開いた直後に「0 セッション / 0 往復」が確定値の
  // ように見えていた。読み込み完了までは 0 ではなく「—」を描く。
  const [statsLoaded, setStatsLoaded] = useState(false);

  const reloadImprovements = async () => {
    setImprovements(await storage.listImprovementActions(20));
  };

  const reloadPendingSrs = async () => {
    const pending = await storage.listProposals("pending");
    setPendingSrs(pending.find((p) => p.category === "srs-params") ?? null);
  };

  // Issue #16: 分析対象期間の開始日（表示用）
  const [windowStart] = useState(() => daysAgoDate(new Date(), 30));

  useEffect(() => {
    let mounted = true;
    (async () => {
      const list = (await storage.listSessions(50)).filter(
        (s) => !isAbortedSession(s),
      );
      const settings = await storage.loadSettings();
      // issue #177: 直近30日の回答数（低サンプル判定）と今週分を一度に取得
      const weekStart = daysAgoDate(new Date(), 6);
      const [answers30, answers7] = await Promise.all([
        storage.listAnswersSince(windowStart),
        storage.listAnswersSince(weekStart),
      ]);
      // Issue #299: 会話セッション（別テーブル）も学習の記録として読む。
      const conversations = await storage.listConversationSessions();
      if (!mounted) return;
      setSelfImproveEnabled(settings.selfImproveEnabled);
      setLlmReady(llmReadiness(settings).ready);
      setRecentAnswers(answers30.length);
      setPeriodStats({
        total: answers30.length,
        correct: answers30.filter((a) => a.correct).length,
      });
      setWeekAnswers(answers7.length);
      // Issue #299: 「N 日学習」も回答日だけだと会話した日が 0 日になる。
      // 直近7日の回答日と会話日の和集合で数える。
      setWeekStudyDays(
        new Set([
          ...answers7.map((a) => a.askedAt.slice(0, 10)),
          ...conversations
            .map((c) => c.updatedAt.slice(0, 10))
            .filter((d) => d >= weekStart),
        ]).size,
      );
      setStudyDates(Array.from(studyDateSet(answers30)));
      setConversationSessions(conversations);
      setSessions(list);
      setStatsLoaded(true);
      await reloadImprovements();
      await reloadPendingSrs();
    })();
    return () => {
      mounted = false;
    };
  }, [storage]);

  // Issue #291: サンプル同梱デッキ込みの合計だけだと「自分が入れた語」より大きい数字が出て、
  // 語彙が増えた実感を持てない。ダッシュボードの主役を自分の語数にし、サンプルは内訳で示す。
  const wordCounts = countWordsByOwnership(state.decks);
  const totalSessions = sessions.length;
  // issue #205: 「平均正答率」はセッションごとの正答率の単純平均だったため、
  // 問題数の多いセッションも少ないセッションも同じ重みになり、
  // 画面の「今週の回答」から暗算した値（正解数 / 回答数）と食い違っていた。
  // 指標を「直近30日の回答のうち正解だった割合」に変え、分母（回答数）と
  // 分子（正解数）を画面にも出す。
  const overallAccuracy =
    periodStats.total > 0
      ? Math.round((periodStats.correct / periodStats.total) * 100)
      : 0;
  // issue #177: 回答が少ないうちは平均正答率を断定しない
  const lowSample = recentAnswers !== null && isLowSample(recentAnswers);
  // issue #177: 直近30日の学習カレンダーと連続学習日
  const todayStr = daysAgoDate(new Date(), 0);
  // Issue #299: 会話をした日も「学習した日」。クイズ／復習の回答日（studyDates）と
  // 会話セッションの更新日を合わせてカレンダー・連続学習日の母集団にする。
  const convDates30 = conversationSessions
    .map((c) => c.updatedAt.slice(0, 10))
    .filter((d) => d >= windowStart);
  const convDates7 = conversationSessions
    .map((c) => c.updatedAt.slice(0, 10))
    .filter((d) => d >= daysAgoDate(new Date(), 6));
  const combinedStudyDates = Array.from(
    new Set([...studyDates, ...convDates30]),
  ).sort();
  const convWeek = conversationSessions.filter(
    (c) =>
      c.turns > 0 && c.updatedAt.slice(0, 10) >= daysAgoDate(new Date(), 6),
  );
  const convWeekTurns = convWeek.reduce((sum, c) => sum + c.turns, 0);
  const convWeekDays = new Set(convDates7).size;
  const studiedSet = new Set(combinedStudyDates);
  const calendarDays = lastNDates(todayStr, 30);
  // Issue #219: 30日を等間隔に並べるだけだと週の塊が見えないので、月曜始まりの
  // 7列に折り返す（先頭は曜日ぶん空ける）。行＝週で「今週はこの行」と読める。
  const calendarPad = mondayWeekdayIndex(calendarDays[0]);
  // Issue #239: マスに日付が無いと塗りの位置から日付を推測するしかない。
  // 日の数字を出し、今日だけ枠で示し、今週の起点も文字で言う。
  const dayOfMonth = (date: string) => Number(date.slice(8, 10));
  const shortDate = (date: string) =>
    `${Number(date.slice(5, 7))}/${dayOfMonth(date)}`;
  // Issue #266: 30日を並べただけだと 10/31 → 11/1 が「31 1」と繋がって見え、
  // どこで月が変わったのか読めない。境目のマスに月を併記する。
  const monthBreaks = new Set(monthBreakDates(calendarDays));
  const rangeLabel = `${shortDate(calendarDays[0])}〜${shortDate(todayStr)}`;
  const weekStart =
    calendarDays[calendarDays.length - 1 - mondayWeekdayIndex(todayStr)];
  const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];
  const streak = streakDays(combinedStudyDates, todayStr);

  // Issue #299: 会話は別テーブルなので「最近のセッション」に一切出てこなかった。
  // 会話した直後でも履歴が空に見えるため、クイズ／復習と会話を新しい順に混ぜる。
  const recentEntries = [
    ...sessions.map((s) => {
      const deck = state.decks.find((d) => d.deckId === s.deckId);
      const lesson = deck?.lessons.find((l) => l.lessonId === s.lessonId);
      return {
        id: `session-${s.id}`,
        at: s.startedAt,
        score: s.scoreRate !== null ? `${Math.round(s.scoreRate * 100)}%` : "-",
        meta: `${deck?.title ?? s.deckId} · ${
          lesson?.title ?? sessionKindLabel(s.kind)
        }`,
      };
    }),
    ...conversationSessions.map((c) => {
      const topic = CONVERSATION_TOPICS.find((t) => t.id === c.topicId);
      return {
        id: `conversation-${c.id}`,
        at: c.updatedAt,
        score: `${c.turns} 往復`,
        meta: topic
          ? `会話（${topic.emoji} ${topic.label}）`
          : "会話（フリー）",
      };
    }),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 10);
  const handleAnalyze = async () => {
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const settings = await storage.loadSettings();
      const providers = providersFromSettings(settings);
      if (providers.length === 0) {
        throw new Error(
          "LLMが設定されていません。設定画面からAPIエンドポイントとモデルを登録してください。",
        );
      }
      const answers = await storage.listAnswersSince(windowStart);
      if (answers.length < 10) {
        throw new Error(
          `分析には直近30日で少なくとも10回の回答が必要です（現在 ${answers.length} 回）。`,
        );
      }
      const input = buildWeaknessInput({
        answers,
        decks: state.decks,
        today: new Date().toISOString().slice(0, 10),
      });
      const result = await analyzeWeaknessWithLlm({ providers, input });
      setReport(result);
    } catch (e) {
      setAnalyzeError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleOptimizeSrs = async () => {
    setSrsOptimizing(true);
    setSrsError(null);
    setSrsApplied(false);
    try {
      const settings = await storage.loadSettings();
      const providers = providersFromSettings(settings);
      if (providers.length === 0) {
        throw new Error(
          "LLMが設定されていません。設定画面からAPIエンドポイントとモデルを登録してください。",
        );
      }
      const answers = await storage.listAnswersSince(windowStart);
      const input = buildSrsOptimizationInput({
        answers,
        params: settings.srsParams,
        today: new Date().toISOString().slice(0, 10),
      });
      const proposal = await proposeSrsParamsWithLlm({ providers, input });
      if (isNoopProposal(proposal, settings.srsParams)) {
        setSrsError(
          `現在のSRSパラメータは最適のようです（${proposal.rationale}）`,
        );
      } else {
        // issue #20: 提案を永続化 — アプリを閉じてもレビューに残る
        const record = makeSrsProposalRecord({
          proposal,
          model: providers[0]?.label ?? "unknown",
        });
        await storage.saveProposal(record);
        await reloadPendingSrs();
      }
    } catch (e) {
      setSrsError(e instanceof Error ? e.message : String(e));
    } finally {
      setSrsOptimizing(false);
    }
  };

  const handleApplySrsProposal = async () => {
    if (!pendingSrs) return;
    try {
      const settings = await storage.loadSettings();
      const proposal = srsProposalFromRecord(pendingSrs);
      // issue #20: 適用と監査ログ書き込みをセットで（previous スナップショット付き）
      const record = makeSrsApplyRecord({
        proposal,
        previous: settings.srsParams,
        model: pendingSrs.model || "unknown",
      });
      await storage.saveSettings({ srsParams: proposalToParams(proposal) });
      await storage.saveImprovementAction(record);
      await storage.saveProposal(decideProposal(pendingSrs, "approved"));
      setSrsApplied(true);
      await reloadImprovements();
      await reloadPendingSrs();
    } catch (e) {
      setSrsError(e instanceof Error ? e.message : String(e));
    }
  };

  // issue #20: 却下も履歴として残す（再提案まで保留バッジが消えないように）
  const handleRejectSrsProposal = async () => {
    if (!pendingSrs) return;
    try {
      await storage.saveProposal(decideProposal(pendingSrs, "rejected"));
      await reloadPendingSrs();
    } catch (e) {
      setSrsError(e instanceof Error ? e.message : String(e));
    }
  };

  // issue #20: 履歴からのロールバック（resolveSrsRollback が安全条件を検証）
  const handleRollback = async (target: ImprovementAction) => {
    setSrsError(null);
    try {
      const settings = await storage.loadSettings();
      const result = resolveSrsRollback(
        improvements,
        target.id,
        settings.srsParams,
      );
      if (!result.ok) {
        setSrsError(result.reason);
        return;
      }
      await storage.saveSettings({ srsParams: result.restore });
      await storage.saveImprovementAction({
        ...target,
        rolledBackAt: new Date().toISOString(),
      });
      await reloadImprovements();
    } catch (e) {
      setSrsError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="container">
      <div className="nav-header">
        <h2>進捗ダッシュボード</h2>
        <button
          className="ghost"
          onClick={() => dispatch({ type: "go", screen: { name: "home" } })}
        >
          戻る
        </button>
      </div>

      <div className="card">
        <div className="card-grid stats-grid">
          <div>
            {/* Issue #219: どの数値が「いつからいつまで」か分からない、という指摘。
                数字カードに期間を明記する。 */}
            <div className="badge">自分の単語（全期間）</div>
            <div className={styles.statValue}>{wordCounts.own} 語</div>
            <div className={styles.statNote}>
              {wordCounts.sample > 0
                ? `サンプル ${wordCounts.sample} 語を除く（登録計 ${wordCounts.total} 語）`
                : "サンプルは含みません"}
            </div>
          </div>
          <div>
            {/* Issue #291: 「直近50件」が回数なのか上限なのか読めなかったので上限と明記する。
                Issue #314: 同じ画面の「会話 1 セッション」と食い違って見えたので、
                この数字はクイズ／復習だけだとラベルで分かるようにする。 */}
            <div className="badge">クイズ/復習セッション数（直近50回まで）</div>
            <div className={styles.statValue}>
              {statsLoaded ? `${totalSessions} 回` : "—"}
            </div>
            <div className={styles.statNote}>
              会話は下の「会話（直近7日）」に別集計
            </div>
          </div>
          <div>
            {/* Issue #315: 回答0件のときに大きな「0%」が出ると「全問不正解」に
                見えるので、0件は数値を出さず「—」にする。 */}
            <div className="badge">正答率（直近30日）</div>
            <div className={styles.statValue} data-testid="dashboard-accuracy">
              {periodStats.total > 0 ? `${overallAccuracy}%` : "—"}
            </div>
            <div className={styles.statNote}>
              {!statsLoaded
                ? "読み込み中…"
                : periodStats.total > 0
                  ? `${periodStats.total} 問中 ${periodStats.correct} 問正解`
                  : "まだ回答がありません"}
            </div>
            {lowSample && periodStats.total > 0 && (
              <div className={styles.statNote}>参考値（データ不足）</div>
            )}
          </div>
          <div>
            {/* Issue #219: 「今週」は実装が直近7日（ローリング）で、週の起点が
                月曜か日曜かで意味が変わる曖昧なラベルだった。実装に合わせて
                「直近7日」と明記する。 */}
            <div className="badge">直近7日の回答</div>
            <div className={styles.statValue}>
              {statsLoaded ? `${weekAnswers} 回` : "—"}
            </div>
            <div className={styles.statNote}>
              {statsLoaded
                ? `${weekStudyDays} 日学習（今日を含む7日間）`
                : "読み込み中…"}
            </div>
            {/* Issue #341: 回答0回なのに「1日学習」と出る理由を同じブロックで言う。 */}
            {convWeekTurns > 0 && (
              <div
                className={styles.statNote}
                data-testid="dashboard-answer-note"
              >
                会話 {convWeekTurns} 往復は回答に数えません
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Issue #177: 学習カレンダー（直近30日）＋連続学習日 */}
      <h3>学習カレンダー</h3>
      <div className="card">
        <p
          className={styles.reportEmpty}
          data-testid="dashboard-calendar-summary"
        >
          <span>
            {statsLoaded ? (
              <>
                直近30日（{rangeLabel}）の学習日: {combinedStudyDates.length} 日
                ・ 連続学習日: <strong>{streak}</strong> 日
              </>
            ) : (
              <>学習カレンダーを読み込み中…</>
            )}
          </span>
        </p>
        {/* Issue #299: 会話は学習の記録に入っていなかったので、会話の量を
            数字で見せる場所が無かった。カレンダーの母集団に会話を含めたうえで、
            直近7日の会話セッション数と往復数を並べる。 */}
        <p className={styles.reportEmpty} data-testid="dashboard-conversation">
          <span>
            {statsLoaded
              ? `会話（直近7日）: ${convWeek.length} セッション / ${convWeekTurns} 往復${
                  convWeekDays > 0 ? `（${convWeekDays} 日）` : ""
                }`
              : "会話（直近7日）: 読み込み中…"}
          </span>
        </p>
        <div className={styles.calendar}>
          {WEEKDAYS.map((label) => (
            <span key={`w-${label}`} className={styles.calWeekday}>
              {label}
            </span>
          ))}
          {Array.from({ length: calendarPad }, (_, i) => (
            <span
              key={`pad-${i}`}
              className={styles.calPad}
              aria-hidden="true"
            />
          ))}
          {calendarDays.map((date) => {
            const monthBreak = monthBreaks.has(date);
            return (
              <span
                key={date}
                className={[
                  styles.calDay,
                  studiedSet.has(date) ? styles.calDayOn : "",
                  date === todayStr ? styles.calDayToday : "",
                  monthBreak ? styles.calDayMonth : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                title={date}
                data-month-break={monthBreak ? "true" : undefined}
                aria-label={`${date}${studiedSet.has(date) ? " 学習あり" : ""}${
                  date === todayStr ? " 今日" : ""
                }${monthBreak ? " 月替わり" : ""}`}
              >
                <span
                  className={
                    monthBreak ? styles.calDayMonthNum : styles.calDayNum
                  }
                >
                  {monthBreak ? shortDate(date) : dayOfMonth(date)}
                </span>
              </span>
            );
          })}
        </div>
        <div className={styles.statNote}>
          数字＝日・ 11/1 のような表記と下線＝月の変わり目 ・
          塗りつぶし＝学習した日 ・ 枠＝今日 ・ 行＝週（月〜日）
          {weekStart
            ? `、今週は ${shortDate(weekStart)}〜${shortDate(todayStr)}`
            : ""}
        </div>
      </div>

      {/* Issue #16: 弱点レポート */}
      <h3>弱点レポート</h3>
      <div className="card">
        {!report && !analyzing && !analyzeError && (
          <div className={styles.reportEmpty}>
            <span>直近30日の回答データから苦手パターンを分析できます。</span>
            <button
              className={`primary ${styles.analyzeButton}`}
              disabled={!llmReady}
              title={llmReady ? undefined : LLM_REQUIRED_TOOLTIP}
              onClick={() => void handleAnalyze()}
            >
              今すぐ分析
            </button>
            {!llmReady && (
              <span className={styles.llmHint} data-testid="dashboard-llm-hint">
                LLMの設定が必要です。
                <button
                  type="button"
                  className={styles.llmHintLink}
                  onClick={() =>
                    dispatch({ type: "go", screen: { name: "settings" } })
                  }
                >
                  設定を開く
                </button>
              </span>
            )}
          </div>
        )}
        {analyzing && (
          <div className={styles.reportEmpty}>
            <span className="loading-dots">分析中...</span>
          </div>
        )}
        {analyzeError && !analyzing && (
          <div className={styles.reportError}>
            <span>{analyzeError}</span>
            <button
              className="ghost"
              onClick={() => setAnalyzeError(null)}
              aria-label="エラーを閉じる"
            >
              とじる
            </button>
          </div>
        )}
        {report && !analyzing && (
          <div className={styles.report}>
            <p className={styles.reportSummary}>{report.summary}</p>
            <ul className={styles.reportCategories}>
              {report.categories.map((c) => (
                <li key={c.category}>
                  <span
                    className={
                      "badge " +
                      (c.strength === "weak"
                        ? styles.badgeWeak
                        : c.strength === "strong"
                          ? styles.badgeStrong
                          : "")
                    }
                  >
                    {STRENGTH_LABEL[c.strength]}
                  </span>{" "}
                  <strong>{c.category}</strong> — {c.advice}
                </li>
              ))}
            </ul>
            {report.recommendedFocus.length > 0 && (
              <p className={styles.reportFocus}>
                特に復習したい語: {report.recommendedFocus.join(", ")}
              </p>
            )}
            <button
              className="ghost"
              onClick={() => void handleAnalyze()}
              disabled={analyzing || !llmReady}
              title={!llmReady ? LLM_REQUIRED_TOOLTIP : undefined}
            >
              再分析
            </button>
          </div>
        )}
      </div>

      {/* Issue #17: SRSパラメータ最適化（提案→承認）。#20: Self-Improveオンのときのみ */}
      <h3>SRS最適化</h3>
      <div className="card">
        {!selfImproveEnabled && (
          <div className={styles.reportEmpty}>
            <span>
              Self-Improveはオフです。設定画面の「Self-Improve（自己改善）」から
              有効にすると、LLMによる復習間隔の調整案を受け取れるようになります。
            </span>
            <button
              className="ghost"
              onClick={() =>
                dispatch({ type: "go", screen: { name: "settings" } })
              }
            >
              設定へ
            </button>
          </div>
        )}
        {selfImproveEnabled && (
          <>
            <p className={styles.reportEmpty}>
              直近{SRS_OPTIMIZATION_MIN_ANSWERS}
              回以上の回答データから、復習間隔の調整案をLLMに提案させます。
              適用は「承認」を押したときだけ。
            </p>
            {srsOptimizing && (
              <div className={styles.reportEmpty}>
                <span className="loading-dots">提案生成中...</span>
              </div>
            )}
            {!srsOptimizing && srsError && (
              <div className={styles.reportError}>
                <span>{srsError}</span>
                <button
                  className="ghost"
                  onClick={() => setSrsError(null)}
                  aria-label="SRSエラーを閉じる"
                >
                  とじる
                </button>
              </div>
            )}
            {!srsOptimizing && srsApplied && (
              <p>
                ✅ SRSパラメータを適用しました。今後の復習間隔に反映されます。
              </p>
            )}
            {!srsOptimizing && pendingSrs && (
              <div className={styles.report}>
                {(() => {
                  let p: SrsProposal | null = null;
                  try {
                    p = srsProposalFromRecord(pendingSrs);
                  } catch {
                    /* payload破損は下にフォールバック表示 */
                  }
                  if (!p) {
                    return (
                      <p className={styles.reportError}>
                        保存された提案の形式が不正です。「SRS調整案を出す」で再作成してください。
                      </p>
                    );
                  }
                  return (
                    <>
                      <p className={styles.reportSummary}>{p.rationale}</p>
                      <p>
                        復習間隔:{" "}
                        {p.intervalDays
                          .map((d, i) => `L${i}=${d}日`)
                          .join(" / ")}
                        {" · "}
                        L3誤答の降格先: L{p.level3WrongDemotesTo}（信頼度:{" "}
                        {p.confidence}）
                      </p>
                      <p className={styles.sessionMeta}>
                        {pendingSrs.createdAt.slice(0, 16).replace("T", " ")} ·{" "}
                        {pendingSrs.model} 提案
                      </p>
                      <div className={styles.sessionRow}>
                        <button
                          className="primary"
                          onClick={() => void handleApplySrsProposal()}
                        >
                          承認して適用
                        </button>
                        <button
                          className="ghost"
                          onClick={() => void handleRejectSrsProposal()}
                        >
                          却下
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
            {!srsOptimizing && !pendingSrs && (
              <button
                className={`primary ${styles.analyzeButton}`}
                disabled={!llmReady}
                title={llmReady ? undefined : LLM_REQUIRED_TOOLTIP}
                onClick={() => void handleOptimizeSrs()}
              >
                {srsApplied ? "もう一度提案させる" : "SRS調整案を出してもらう"}
              </button>
            )}
            {!llmReady && (
              <p className={styles.llmHint}>
                LLMの設定が必要です。
                <button
                  type="button"
                  className={styles.llmHintLink}
                  onClick={() =>
                    dispatch({ type: "go", screen: { name: "settings" } })
                  }
                >
                  設定を開く
                </button>
              </p>
            )}
          </>
        )}
      </div>

      {/* Issue #20: 改善履歴（承認→適用→ロールバックの監査ログ） */}
      <h3>改善履歴</h3>
      <div className="card">
        {improvements.length === 0 && (
          <p className={styles.reportEmpty}>
            まだ改善の適用履歴はありません。SRS最適化で提案を承認すると、
            ここに根拠・モデル・ロールバック先が記録されます。
          </p>
        )}
        {improvements.map((a) => (
          <div key={a.id} className={styles.sessionRow}>
            <div>
              <span className="badge">
                {a.category === "srs-params" ? "SRSパラメータ" : a.category}
              </span>{" "}
              {a.rationale}
              <div className={styles.sessionMeta}>
                {a.appliedAt.slice(0, 16).replace("T", " ")} · {a.model} · 間隔{" "}
                {a.applied.intervalDays.join("/")}日 · 従来{" "}
                {a.previous.intervalDays.join("/")}日 に戻せる
              </div>
            </div>
            {a.rolledBackAt ? (
              <span className="badge">ロールバック済み</span>
            ) : (
              <button className="ghost" onClick={() => void handleRollback(a)}>
                ロールバック
              </button>
            )}
          </div>
        ))}
      </div>

      <h3>最近のセッション</h3>
      {recentEntries.length === 0 && (
        <p className="card">まだ学習履歴がありません</p>
      )}
      {recentEntries.map((e) => (
        <div key={e.id} className="card">
          <div className={styles.sessionRow}>
            <span>{e.at.slice(0, 10)}</span>
            <span>{e.score}</span>
          </div>
          <div className={styles.sessionMeta}>{e.meta}</div>
        </div>
      ))}
    </div>
  );
}
