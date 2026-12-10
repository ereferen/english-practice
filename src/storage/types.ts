import type { ChatMessage } from "../domain/conversation";

export interface ReviewState {
  deckId: string;
  wordId: string;
  level: 0 | 1 | 2 | 3;
  lastResult: "correct" | "wrong" | null;
  lastSeenAt: string | null;
  dueAt: string | null;
  correctStreak: number;
  wrongTotal: number;
}

export interface SessionRecord {
  id: string;
  deckId: string;
  lessonId: string;
  startedAt: string;
  endedAt: string | null;
  kind: "learn" | "quiz" | "review";
  scoreRate: number | null;
}

export interface AnswerEvent {
  id: string;
  sessionId: string;
  wordId: string;
  askedAt: string;
  correct: boolean;
  latencyMs: number;
}

export interface Settings {
  dailyGoalWords: number;
  soundEnabled: boolean;
  dataVersion: number;
  llmApiEndpoint: string;
  llmModel: string;
  llmApiKey: string;
  // フォールバックプロバイダ（issue #18/#21: プライマリ失敗時のみ使用）。空なら無効
  llmFallbackApiEndpoint: string;
  llmFallbackModel: string;
  llmFallbackApiKey: string;
  // issue #17: SRSパラメータ最適化（LLM提案→ユーザー承認で適用）
  srsParams: SrsParams;
  // issue #20: Self-Improve 承認UX。デフォルト = オフ（明示的に有効化する）
  selfImproveEnabled: boolean;
  autoApplyLevel: AutoApplyLevel;
  // issue #122/#123: 最後に接続テストが成功したプライマリエンドポイント。
  // 現在の llmApiEndpoint と一致しない間は「未検証」扱い（会話送信ゲート）。
  // DEFAULT_SETTINGS スプレッドで補完されるため IndexedDB マイグレーション不要。
  llmVerifiedEndpoint: string;
  // issue #121: 初回セットアップウィザードを「スキップ/完了」したか。
  // false かつ llmApiEndpoint が初期値の間だけ、初回起動時にウィザードを出す。
  // これも DEFAULT_SETTINGS スプレッドで補完される（マイグレーション不要）。
  llmSetupDismissed: boolean;
  /**
   * issue #181: 個別に非表示にしたデッキ（サンプル/自分のデッキ問わず）。
   * 以前は「すべてのデータを削除」しか消す手段が無く、サンプルの3デッキや
   * 使わない自分のデッキが一覧に居座っていた。DEFAULT_SETTINGS スプレッドで
   * 補完されるため IndexedDB マイグレーションは不要。
   */
  /**
   * issue #274: 最後に選んだ話題。会話セッション側の topicId は「学習者が
   * 1往復以上話したセッション」にしか残らないため、話題を選んだだけで
   * タブを離れた場合の復元はこちらで担保する。
   */
  conversationTopicId: string | null;
  hiddenDeckIds: string[];
}

/**
 * issue #20: 自動適用レベル。基本方針は「デフォルトはすべて提案のみ」。
 * - none: すべての提案は承認必須
 * - quiz: 問題生成（#15）のみ自動適用、パラメータ変更は承認必須
 * - all: 安全範囲（clamp済み）の提案なら自動適用してよいカテゴリに限り適用
 */
export type AutoApplyLevel = "none" | "quiz" | "all";

/**
 * issue #17: SRS（間隔反復）のパラメータ。デフォルトは従来の固定挙動と一致。
 * loadSettings() の DEFAULT_SETTINGS スプレッドで既存行にも補完されるため
 * IndexedDB スキーマ変更は不要（破壊的マイグレーションなし）。
 */
export interface SrsParams {
  /** level n 正答後の復習間隔（日）。index=level 0..3 */
  intervalDays: [number, number, number, number];
  /** level 3 で誤答した際の降格先（level<=2 の誤答は従来どおり level 0） */
  level3WrongDemotesTo: 0 | 1 | 2;
}

/** issue #17: 従来の固定挙動（level2=翌日 / level3=4日後 / level3誤答はlevel1へ） */
export const DEFAULT_SRS_PARAMS: SrsParams = {
  intervalDays: [0, 0, 1, 4],
  level3WrongDemotesTo: 1,
};

export interface StorageProvider {
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Partial<Settings>): Promise<void>;

  loadReview(deckId: string, wordId: string): Promise<ReviewState | undefined>;
  saveReview(state: ReviewState): Promise<void>;
  loadDueReviews(deckId: string | null, today: string): Promise<ReviewState[]>;
  loadWeakWords(limit?: number): Promise<ReviewState[]>;

  startSession(record: SessionRecord): Promise<void>;
  endSession(
    sessionId: string,
    endedAt: string,
    scoreRate: number,
  ): Promise<void>;
  listSessions(limit?: number): Promise<SessionRecord[]>;

  recordAnswer(event: AnswerEvent): Promise<void>;
  countAnswersSince(date: string): Promise<number>;
  /** 弱点分析 (issue #16): 指定日付以降の AnswerEvent を全部返す */
  listAnswersSince(date: string): Promise<AnswerEvent[]>;

  // LLM生成クイズ (issue #15)
  saveGeneratedQuiz(set: GeneratedQuizSet): Promise<void>;
  listGeneratedQuizzes(
    deckId: string,
    lessonId: string,
    limit?: number,
  ): Promise<GeneratedQuizSet[]>;
  deleteGeneratedQuiz(id: string): Promise<void>;

  // ユーザーデッキ（会話抽出の承認保存、issue #19）
  saveUserDeck(record: UserDeckRecord): Promise<void>;
  listUserDecks(): Promise<UserDeckRecord[]>;
  deleteUserDeck(deckId: string): Promise<void>;

  // 改善アクション履歴（issue #20: 承認→適用→ロールバックの監査ログ）
  saveImprovementAction(record: ImprovementAction): Promise<void>;
  listImprovementActions(limit?: number): Promise<ImprovementAction[]>;

  // 未承認の改善提案（issue #20: 提案レビュー画面・Homeバッジ）
  saveProposal(record: ProposalRecord): Promise<void>;
  listProposals(status?: ProposalStatus): Promise<ProposalRecord[]>;

  // 会話ログの退避（issue #138: タブ離脱・リロードで会話が消える）
  saveConversation(record: ConversationRecord): Promise<void>;
  loadConversation(id?: string): Promise<ConversationRecord | undefined>;
  deleteConversation(id?: string): Promise<void>;

  // 会話セッションの複数保持（issue #148: 直近1セッションしか残らず昨日の続きができない）
  saveConversationSession(record: ConversationSessionRecord): Promise<void>;
  listConversationSessions(): Promise<ConversationSessionMeta[]>;
  loadConversationSession(
    id: string,
  ): Promise<ConversationSessionRecord | undefined>;
  deleteConversationSession(id: string): Promise<void>;

  exportAll(): Promise<unknown>;
  importAll(data: unknown): Promise<void>;
  clearAll(): Promise<void>;
}

/**
 * issue #138: 英会話の会話ログ。`ConversationScreen` のローカル state だけだと
 * タブ離脱（＝アンマウント）で丸ごと消えていた。直近1セッション分を退避し、
 * 戻ってきたときに続きから話せるようにする。
 * ※ 追加テーブルのみで既存データの移行は不要（db.version(7)）。
 */
export interface ConversationRecord {
  /** 直近1セッションのみ保持する固定キー（"latest"） */
  id: string;
  messages: ChatMessage[];
  /** 送信前に入力していた下書き（issue #138: 下書きも消えていた） */
  draft: string;
  /**
   * issue #158: 選択中の話題（`ConversationTopic.id`）。画面を離れて戻ると
   * ローカル state が消えて「フリー」に戻っていたため、会話ログと一緒に退避する。
   * 未選択（フリー）は null。非インデックスフィールドなので Dexie の
   * バージョンアップは不要（破壊的変更ではない）。
   */
  topicId?: string | null;
  updatedAt: string;
}

/** issue #138: 保持するのは直近1セッションのみ（無制限に貯めない） */
export const CONVERSATION_RECORD_ID = "latest";

/**
 * issue #148: 英会話の会話セッション。旧 `conversations` テーブル（固定キー "latest"）は
 * 直近1件しか持てず、昨日の続きができなかった。セッション単位のレコードを別テーブルに
 * 追加し、直近 MAX_CONVERSATION_SESSIONS 件を残して日付で選べるようにする。
 * ※ 追加テーブルのみ。既存 `conversations` はそのまま（移行なし）。
 */
export interface ConversationSessionRecord {
  /** セッション ID（crypto.randomUUID() 等で発番） */
  id: string;
  messages: ChatMessage[];
  /** 送信前に入力していた下書き */
  draft: string;
  /**
   * issue #148: 選択中の話題（`ConversationTopic.id`）。issue #158 で
   * `ConversationRecord` に入れたのと同じ理由で、セッションを切り替えたときも
   * 「フリー」に戻らないよう一緒に退避する。非インデックスフィールドなので
   * Dexie のバージョンアップは不要（破壊的変更ではない）。
   */
  topicId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** セッション選択 UI 用の軽量メタ（本文は含めない） */
export interface ConversationSessionMeta {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** 会話の往復数（メッセージ数ではなくターン数） */
  turns: number;
  /**
   * 一覧に出す見出し。Issue #373: 冒頭の自分の発言ではなく末尾の発言
   * （相手の発言を優先）を使う。会話が無ければ空文字。
   */
  preview: string;
  /** Issue #248: 一覧で「先週の旅行の回」を選べるように話題も返す。 */
  topicId?: string | null;
}

/** issue #148: 保持する会話セッションの上限（これを超えたら古い順に削除） */
export const MAX_CONVERSATION_SESSIONS = 3;

export interface UserDeckMeta {
  id: string;
  source: "bundled" | "import";
  title: string;
  level: string;
}

/**
 * issue #19: 会話ログ抽出から承認後に保存するユーザーデッキ。
 * deck は content/schema の deckSchema 検証済み（source: "conversation"）。
 */
export interface UserDeckRecord {
  deckId: string;
  deck: import("../content/schema").Deck;
  /** 抽出元の会話ログターン数（UI の出所表示用） */
  sourceTurns: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * issue #20: Self-Improve の「適用」履歴（承認フローの監査ログ）。
 * LLM 提案をユーザー承認して適用した記録だけを保存する。
 * previous を保持することで特定提案のロールバックを可能にする。
 * ※ 追加テーブルのみで既存データへの移行は不要（db.version(4)）。
 */
export type ImprovementCategory = "srs-params";

export interface ImprovementAction {
  /** uuid */
  id: string;
  category: ImprovementCategory;
  /** 提案時の根拠文（LLM rationale or 人手入力のメモ） */
  rationale: string;
  /** 提案を出したモデル/プロバイダ名。人手適用なら "manual" */
  model: string;
  /** 適用日時 ISO */
  appliedAt: string;
  /** 適用後のパラメータスナップショット */
  applied: SrsParams;
  /** 適用前のパラメータスナップショット（ロールバック先） */
  previous: SrsParams;
  /** ロールバック済みならその日時 ISO */
  rolledBackAt: string | null;
}

/**
 * issue #20: 未承認の改善提案（提案レビュー画面 & Homeバッジ）。
 * #17 の SRS 提案のように「LLMが出したが生かせていない」案を永続化し、
 * 承認/却下までアプリを閉じても失われないようにする。
 * payload は category ごとに形が違うので unknown にし、
 * domain 側（proposals.ts）でパースする。
 */
export type ProposalStatus = "pending" | "approved" | "rejected";

export type ProposalCategory = "srs-params";

export interface ProposalRecord {
  /** uuid */
  id: string;
  category: ProposalCategory;
  status: ProposalStatus;
  /** category ごとの提案本体（SRSなら SrsProposal）。保存時 domain でJSON化検証済み */
  payload: unknown;
  /** 提案を出したモデル/プロバイダ名 */
  model: string;
  createdAt: string;
  /** 承認/却下した日時 ISO */
  decidedAt: string | null;
}

/** LLM生成クイズの保存単位 (issue #15) */
export type GeneratedQuizSource = "llm-supplement" | "llm-wrong-focus";

export interface GeneratedQuizSet {
  /** batchId（quizId のプレフィックスにもなる一意ID） */
  id: string;
  deckId: string;
  lessonId: string;
  source: GeneratedQuizSource;
  /** 対象となった wordId のリスト */
  words: string[];
  /** deck.quizSchema 検証済みの Quiz（4択・choiceId は c0..c3） */
  quizzes: import("../content/schema").Quiz[];
  /** 検証ですてられた問題数 */
  rejected: number;
  generatedAt: string;
  model: string;
}

export const DEFAULT_SETTINGS: Settings = {
  dailyGoalWords: 10,
  soundEnabled: true,
  dataVersion: 1,
  llmApiEndpoint: "http://localhost:11434/v1",
  llmModel: "deepseek-v4-flash",
  llmApiKey: "",
  llmFallbackApiEndpoint: "",
  llmFallbackModel: "",
  llmFallbackApiKey: "",
  srsParams: DEFAULT_SRS_PARAMS,
  selfImproveEnabled: false,
  autoApplyLevel: "none",
  llmVerifiedEndpoint: "",
  llmSetupDismissed: false,
  conversationTopicId: null,
  hiddenDeckIds: [],
};

export function progressKey(deckId: string, wordId: string): string {
  return `${deckId}/${wordId}`;
}
