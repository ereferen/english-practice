import { db } from "./db";
import type {
  AnswerEvent,
  ConversationRecord,
  ConversationSessionMeta,
  ConversationSessionRecord,
  GeneratedQuizSet,
  ImprovementAction,
  ProposalRecord,
  ProposalStatus,
  ReviewState,
  SessionRecord,
  Settings,
  StorageProvider,
  UserDeckRecord,
} from "./types";
import {
  CONVERSATION_RECORD_ID,
  DEFAULT_SETTINGS,
  MAX_CONVERSATION_SESSIONS,
} from "./types";

type PreviewMessage = { role: string; content: string; failed?: boolean };

/**
 * Issue #373: 過去セッション一覧のプレビューは「続きから再開する」ための
 * 見分けが付く必要がある。冒頭の自分の発言だと同じ話題の回が全部同じに見えるので、
 * 末尾の相手の発言を優先し、相手がいなければ末尾の自分の発言を返す。
 * 失敗した送信は会話の末尾ではないので飛ばす。
 */
function pickSessionPreview(messages: readonly PreviewMessage[]): string {
  const usable = messages.filter((m) => !m.failed && m.content.trim() !== "");
  const lastAssistant = [...usable]
    .reverse()
    .find((m) => m.role === "assistant");
  if (lastAssistant) return lastAssistant.content;
  const lastUser = [...usable].reverse().find((m) => m.role === "user");
  return lastUser?.content ?? "";
}

export class DexieStorageProvider implements StorageProvider {
  /**
   * Issue #342: saveSettings() は「読み → 書き」の2段で、呼び出し側が await
   * しない保存（Settings のアンマウント時など）は次画面の loadSettings() と
   * 競合する。保存が終わる前にホームが読むと 1 世代前の目標値が表示される。
   * 書き込みを直列化し、読み取りは滞留中の書き込み完了を待つ。
   */
  private settingsQueue: Promise<void> = Promise.resolve();

  private async readSettings(): Promise<Settings> {
    const row = await db.settings.get(1);
    // 既存行に後から追加したキー（フォールバック設定など）が無い場合は
    // デフォルトで補完する
    return row
      ? { ...DEFAULT_SETTINGS, ...(row as Settings) }
      : DEFAULT_SETTINGS;
  }

  async loadSettings(): Promise<Settings> {
    await this.settingsQueue;
    return this.readSettings();
  }

  saveSettings(settings: Partial<Settings>): Promise<void> {
    const write = this.settingsQueue.then(async () => {
      const current = await this.readSettings();
      await db.settings.put({ ...current, ...settings, id: 1 } as Settings & {
        id: number;
      });
    });
    // 失敗しても後続の保存・読み取りを止めない（呼び出し側へは write で伝える）
    this.settingsQueue = write.catch(() => {});
    return write;
  }

  async loadReview(
    deckId: string,
    wordId: string,
  ): Promise<ReviewState | undefined> {
    return db.review.where({ deckId, wordId }).first();
  }

  async saveReview(state: ReviewState): Promise<void> {
    await db.review.put(state);
  }

  async loadDueReviews(
    deckId: string | null,
    today: string,
  ): Promise<ReviewState[]> {
    let col = db.review.where("dueAt").belowOrEqual(today);
    if (deckId) {
      const all = await col.toArray();
      return all.filter((r) => r.deckId === deckId);
    }
    return col.toArray();
  }

  async loadWeakWords(limit = 50): Promise<ReviewState[]> {
    return db.review.where("wrongTotal").aboveOrEqual(2).limit(limit).toArray();
  }

  async startSession(record: SessionRecord): Promise<void> {
    await db.sessions.add(record);
  }

  async endSession(
    sessionId: string,
    endedAt: string,
    scoreRate: number,
  ): Promise<void> {
    await db.sessions.update(sessionId, { endedAt, scoreRate });
  }

  async listSessions(limit = 100): Promise<SessionRecord[]> {
    return db.sessions.orderBy("startedAt").reverse().limit(limit).toArray();
  }

  async recordAnswer(event: AnswerEvent): Promise<void> {
    await db.answers.add(event);
  }

  async countAnswersSince(date: string): Promise<number> {
    return db.answers.where("askedAt").aboveOrEqual(date).count();
  }

  async listAnswersSince(date: string): Promise<AnswerEvent[]> {
    return db.answers.where("askedAt").aboveOrEqual(date).toArray();
  }

  async saveGeneratedQuiz(set: GeneratedQuizSet): Promise<void> {
    await db.generatedQuizzes.put(set);
  }

  async listGeneratedQuizzes(
    deckId: string,
    lessonId: string,
    limit = 20,
  ): Promise<GeneratedQuizSet[]> {
    return db.generatedQuizzes
      .where("[deckId+lessonId]")
      .equals([deckId, lessonId])
      .reverse()
      .sortBy("generatedAt")
      .then((rows) => rows.slice(0, limit));
  }

  async deleteGeneratedQuiz(id: string): Promise<void> {
    await db.generatedQuizzes.delete(id);
  }

  // issue #19: 会話抽出ユーザーデッキ
  async saveUserDeck(record: UserDeckRecord): Promise<void> {
    await db.userDecks.put(record);
  }

  async listUserDecks(): Promise<UserDeckRecord[]> {
    return db.userDecks.toArray();
  }

  async deleteUserDeck(deckId: string): Promise<void> {
    await db.userDecks.delete(deckId);
    // 抽出デッキの復習状態も併せて削除（ロールバック相当）
    await db.review.where("deckId").equals(deckId).delete();
  }

  // issue #20: 改善アクション履歴（承認→適用→ロールバックの監査ログ）
  async saveImprovementAction(record: ImprovementAction): Promise<void> {
    await db.improvementActions.put(record);
  }

  async listImprovementActions(limit = 50): Promise<ImprovementAction[]> {
    return db.improvementActions
      .orderBy("appliedAt")
      .reverse()
      .limit(limit)
      .toArray();
  }

  // issue #20: 未承認の改善提案（提案レビュー画面・Homeバッジ）
  async saveProposal(record: ProposalRecord): Promise<void> {
    await db.proposals.put(record);
  }

  async listProposals(status?: ProposalStatus): Promise<ProposalRecord[]> {
    const base = status
      ? db.proposals.where("status").equals(status)
      : db.proposals.toCollection();
    const rows = await base.sortBy("createdAt");
    return rows.reverse();
  }

  // issue #138: 会話ログ（直近1セッション）の退避・復元
  async saveConversation(record: ConversationRecord): Promise<void> {
    await db.conversations.put(record);
  }

  async loadConversation(
    id = CONVERSATION_RECORD_ID,
  ): Promise<ConversationRecord | undefined> {
    return db.conversations.get(id);
  }

  async deleteConversation(id = CONVERSATION_RECORD_ID): Promise<void> {
    await db.conversations.delete(id);
  }

  // issue #148: 会話セッションを複数保持する。保存のたびに古いセッションを
  // MAX_CONVERSATION_SESSIONS 件まで剪定する（無制限に貯めない）。
  async saveConversationSession(
    record: ConversationSessionRecord,
  ): Promise<void> {
    await db.conversationSessions.put(record);
    const all = await db.conversationSessions.orderBy("updatedAt").toArray();
    // Issue #354: sessions with no successful user turn (a send that failed and
    // was then abandoned by switching topics) are not conversations. Drop them
    // so they don't hold one of the MAX_CONVERSATION_SESSIONS slots.
    const isEmpty = (r: ConversationSessionRecord) =>
      !r.messages.some((m) => m.role === "user" && !m.failed);
    const stale = all.filter((r) => r.id !== record.id && isEmpty(r));
    const kept = all.filter((r) => !stale.includes(r));
    const excess = kept.length - MAX_CONVERSATION_SESSIONS;
    const toDelete = [
      ...stale.map((r) => r.id),
      ...(excess > 0 ? kept.slice(0, excess).map((r) => r.id) : []),
    ];
    if (toDelete.length) await db.conversationSessions.bulkDelete(toDelete);
  }

  async listConversationSessions(): Promise<ConversationSessionMeta[]> {
    const rows = await db.conversationSessions.orderBy("updatedAt").toArray();
    // 新しい順（一覧の先頭が直近セッション）
    return rows
      .reverse()
      // Issue #354: legacy rows saved before the save-path fix can still have
      // 0 turns; hide them so the picker and dashboard count only real chats.
      .filter((r) => r.messages.some((m) => m.role === "user" && !m.failed))
      .map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        turns: r.messages.filter((m) => m.role === "user" && !m.failed).length,
        // Issue #373: 冒頭の自分の発言だと、同じ話題を何度もやったとき一覧が
        // 全部同じに見えて「どれを続きから開くか」選べない。末尾の相手の発言を
        // 優先し、無ければ末尾の自分の発言にする。
        preview: pickSessionPreview(r.messages),
        // Issue #248: 話題ごとにセッションが分かれるので、一覧に話題を出す。
        topicId: r.topicId ?? null,
      }));
  }

  async loadConversationSession(
    id: string,
  ): Promise<ConversationSessionRecord | undefined> {
    return db.conversationSessions.get(id);
  }

  async deleteConversationSession(id: string): Promise<void> {
    await db.conversationSessions.delete(id);
  }

  async exportAll(): Promise<unknown> {
    return {
      settings: (await db.settings.toArray()).map(redactApiKeys),
      review: await db.review.toArray(),
      sessions: await db.sessions.toArray(),
      answers: await db.answers.toArray(),
      generatedQuizzes: await db.generatedQuizzes.toArray(),
      userDecks: await db.userDecks.toArray(),
      improvementActions: await db.improvementActions.toArray(),
      proposals: await db.proposals.toArray(),
      conversations: await db.conversations.toArray(),
      conversationSessions: await db.conversationSessions.toArray(),
    };
  }

  async importAll(data: unknown): Promise<void> {
    const payload = data as {
      settings?: (Settings & { id: number })[];
      review?: ReviewState[];
      sessions?: SessionRecord[];
      answers?: AnswerEvent[];
      generatedQuizzes?: GeneratedQuizSet[];
      userDecks?: UserDeckRecord[];
      improvementActions?: ImprovementAction[];
      proposals?: ProposalRecord[];
      conversations?: ConversationRecord[];
      conversationSessions?: ConversationSessionRecord[];
    };
    // Issue #180: バックアップからは API キーを除外するため、復元時にキーが
    // 空なら現在の設定値を残す（同じ端末での復元で入れ直しを不要にする）。
    const existingSettings = await db.settings.get(1);
    const incoming = payload.settings?.map((s) => ({
      ...s,
      llmApiKey: s.llmApiKey?.trim()
        ? s.llmApiKey
        : (existingSettings?.llmApiKey ?? ""),
      llmFallbackApiKey: s.llmFallbackApiKey?.trim()
        ? s.llmFallbackApiKey
        : (existingSettings?.llmFallbackApiKey ?? ""),
    }));
    await db.transaction(
      "rw",
      [
        db.settings,
        db.review,
        db.sessions,
        db.answers,
        db.generatedQuizzes,
        db.userDecks,
        db.improvementActions,
        db.proposals,
        db.conversations,
        db.conversationSessions,
      ],
      async () => {
        await db.settings.clear();
        await db.review.clear();
        await db.sessions.clear();
        await db.answers.clear();
        await db.generatedQuizzes.clear();
        await db.userDecks.clear();
        await db.improvementActions.clear();
        await db.proposals.clear();
        await db.conversations.clear();
        await db.conversationSessions.clear();
        if (incoming?.length) await db.settings.bulkAdd(incoming);
        if (payload.review?.length) await db.review.bulkAdd(payload.review);
        if (payload.sessions?.length)
          await db.sessions.bulkAdd(payload.sessions);
        if (payload.answers?.length) await db.answers.bulkAdd(payload.answers);
        if (payload.generatedQuizzes?.length)
          await db.generatedQuizzes.bulkAdd(payload.generatedQuizzes);
        if (payload.userDecks?.length)
          await db.userDecks.bulkAdd(payload.userDecks);
        if (payload.improvementActions?.length)
          await db.improvementActions.bulkAdd(payload.improvementActions);
        if (payload.proposals?.length)
          await db.proposals.bulkAdd(payload.proposals);
        if (payload.conversations?.length)
          await db.conversations.bulkAdd(payload.conversations);
        if (payload.conversationSessions?.length)
          await db.conversationSessions.bulkAdd(payload.conversationSessions);
      },
    );
  }

  async clearAll(): Promise<void> {
    await db.delete();
  }
}

/**
 * Issue #180: 「バックアップをダウンロード」で API キーが平文で出力されていた。
 * バックアップは共有・クラウド保存され得るので、書き出す設定レコードから
 * API キーだけを取り除く（復元側で空キーは現行値で補完する）。
 */
function redactApiKeys(record: Settings & { id?: number }): Settings {
  return { ...record, llmApiKey: "", llmFallbackApiKey: "" };
}

export const storage = new DexieStorageProvider();
