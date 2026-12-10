// @vitest-environment node
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { db } from "./db";
import { DexieStorageProvider } from "./dexieProvider";
import { makeReviewState } from "../domain/srs";
import {
  CONVERSATION_RECORD_ID,
  DEFAULT_SETTINGS,
  MAX_CONVERSATION_SESSIONS,
} from "./types";
import type { Settings } from "./types";

// Issue #107: loadWeakWords() queried review.wrongTotal, which was not an
// indexed field — the query threw SchemaError inside the generation-prep
// pipeline and the 苦手語トレーニング spinner never ended. These tests run
// against a real (fake) IndexedDB so the schema itself is under test.

describe("Dexie schema (issue #107)", () => {
  const storage = new DexieStorageProvider();

  it("loadWeakWords returns rows with wrongTotal >= 2 without throwing", async () => {
    await db.review.put(makeReviewState("deckA", "weak-1", { wrongTotal: 2 }));
    await db.review.put(makeReviewState("deckA", "fine-1", { wrongTotal: 1 }));
    await db.review.put(makeReviewState("deckB", "weak-2", { wrongTotal: 3 }));
    const weak = await storage.loadWeakWords(50);
    expect(weak.map((w) => w.wordId).sort()).toEqual(["weak-1", "weak-2"]);
    await db.review.bulkDelete(["weak-1", "fine-1", "weak-2"]);
  });

  it("review keeps the compound [deckId+wordId] key (loadReview round-trip)", async () => {
    await storage.saveReview(
      makeReviewState("deckA", "persist-1", { level: 2, wrongTotal: 0 }),
    );
    const r = await storage.loadReview("deckA", "persist-1");
    expect(r?.level).toBe(2);
    await db.review.delete("persist-1");
  });

  it("survives a simulated reload (close + reopen the same DB name)", async () => {
    await storage.saveReview(
      makeReviewState("deckA", "durable-1", { level: 1, wrongTotal: 0 }),
    );
    db.close();
    await db.open(); // same name + schema — data must still be there
    const storage2 = new DexieStorageProvider();
    const r = await storage2.loadReview("deckA", "durable-1");
    expect(r?.level).toBe(1);
    await storage2.loadWeakWords(10); // must not throw after reopen either
    await db.review.delete("durable-1");
  });
});

// Issue #138: 会話ログは ConversationScreen のローカル state だけだったため、
// タブ離脱・リロードで丸ごと消えていた。新しい conversations テーブル
// （db.version(7)）が実 IndexedDB 上で開けて往復できることをここで担保する。
describe("Dexie conversations table (issue #138)", () => {
  const storage = new DexieStorageProvider();

  it("saves and restores the latest conversation across a reload", async () => {
    await storage.saveConversation({
      id: CONVERSATION_RECORD_ID,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "Hi! How are you?",
          createdAt: "2026-09-27T12:00:00.000Z",
        },
      ],
      draft: "half typed",
      updatedAt: "2026-09-27T12:00:05.000Z",
    });

    db.close();
    await db.open();
    const storage2 = new DexieStorageProvider();
    const saved = await storage2.loadConversation();

    expect(saved?.messages.map((m) => m.content)).toEqual(["Hi! How are you?"]);
    expect(saved?.draft).toBe("half typed");

    await storage2.deleteConversation();
    expect(await storage2.loadConversation()).toBeUndefined();
  });
});

// Issue #148: 直近1セッションしか残らず「昨日の続き」ができなかった。
// 別テーブル（db.version(8) conversationSessions）に複数セッションを保持し、
// MAX_CONVERSATION_SESSIONS 件を超えたら古い順に剪定されることを担保する。
describe("Dexie conversation sessions (issue #148)", () => {
  const storage = new DexieStorageProvider();

  const makeSession = (
    id: string,
    updatedAt: string,
    firstUserMessage = `hello from ${id}`,
  ) => ({
    id,
    messages: [
      {
        id: `${id}-m1`,
        role: "user" as const,
        content: firstUserMessage,
        createdAt: updatedAt,
      },
      {
        id: `${id}-m2`,
        role: "assistant" as const,
        content: "Hi there!",
        createdAt: updatedAt,
      },
    ],
    draft: "",
    createdAt: updatedAt,
    updatedAt,
  });

  it("keeps several sessions and lists them newest first", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession(
      makeSession("s1", "2026-09-25T10:00:00.000Z"),
    );
    await storage.saveConversationSession(
      makeSession("s2", "2026-09-26T10:00:00.000Z"),
    );

    const list = await storage.listConversationSessions();
    expect(list.map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(list[0].turns).toBe(1);
    // Issue #373: プレビューは末尾の相手の発言
    expect(list[0].preview).toBe("Hi there!");

    const restored = await storage.loadConversationSession("s1");
    expect(restored?.messages.map((m) => m.content)).toEqual([
      "hello from s1",
      "Hi there!",
    ]);
    expect(await storage.loadConversationSession("missing")).toBeUndefined();
  });

  it("プレビューは末尾の相手の発言で、同じ話題の回を見分けられる（#373）", async () => {
    await db.conversationSessions.clear();
    const base = makeSession("t1", "2026-09-28T10:00:00.000Z");
    await storage.saveConversationSession({
      ...base,
      messages: [
        {
          id: "t1-m1",
          role: "user" as const,
          content: "I play Apex with my friends almost every night.",
          createdAt: base.createdAt,
        },
        {
          id: "t1-m2",
          role: "assistant" as const,
          content: "Nice! What rank are you?",
          createdAt: base.createdAt,
        },
        {
          id: "t1-m3",
          role: "user" as const,
          content: "Diamond.",
          createdAt: base.updatedAt,
        },
        {
          id: "t1-m4",
          role: "assistant" as const,
          content: "That's impressive. How long did it take?",
          createdAt: base.updatedAt,
        },
      ],
    });

    const list = await storage.listConversationSessions();
    expect(list[0].turns).toBe(2);
    expect(list[0].preview).toBe("That's impressive. How long did it take?");
  });

  it("does not count failed sends as turns (issue #313)", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession({
      ...makeSession("f1", "2026-09-27T10:00:00.000Z"),
      messages: [
        {
          id: "f1-m1",
          role: "user" as const,
          content: "hello from f1",
          createdAt: "2026-09-27T10:00:00.000Z",
        },
        {
          id: "f1-m2",
          role: "assistant" as const,
          content: "Hi there!",
          createdAt: "2026-09-27T10:00:00.000Z",
        },
        {
          id: "f1-m3",
          role: "user" as const,
          content: "this one never reached the LLM",
          createdAt: "2026-09-27T10:01:00.000Z",
          failed: true,
        },
      ],
    });

    const list = await storage.listConversationSessions();
    expect(list[0].turns).toBe(1);
    expect(list[0].preview).toBe("Hi there!");
  });

  it("0往復（失敗した送信だけ）のセッションは一覧に出さず、枠も食わない（#354）", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession({
      ...makeSession("empty", "2026-09-19T10:00:00.000Z"),
      messages: [
        {
          id: "e1",
          role: "user" as const,
          content: "never reached the server",
          createdAt: "2026-09-19T10:00:00.000Z",
          failed: true,
        },
      ],
    });
    await storage.saveConversationSession(
      makeSession("real", "2026-09-20T10:00:00.000Z"),
    );

    const list = await storage.listConversationSessions();
    expect(list.map((s) => s.id)).toEqual(["real"]);
    // 失敗発言だけの器は、次の保存時に掃除される（3枠を占め続けない）
    expect(await storage.loadConversationSession("empty")).toBeUndefined();
  });

  it("prunes the oldest session once the cap is exceeded", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession(
      makeSession("old", "2026-09-20T10:00:00.000Z"),
    );
    await storage.saveConversationSession(
      makeSession("mid", "2026-09-21T10:00:00.000Z"),
    );
    await storage.saveConversationSession(
      makeSession("new", "2026-09-22T10:00:00.000Z"),
    );
    // 4 件目を保存 → 最も古い "old" が消える
    await storage.saveConversationSession(
      makeSession("newest", "2026-09-23T10:00:00.000Z"),
    );

    expect(await db.conversationSessions.count()).toBe(
      MAX_CONVERSATION_SESSIONS,
    );
    expect(await storage.loadConversationSession("old")).toBeUndefined();

    const list = await storage.listConversationSessions();
    expect(list.map((s) => s.id)).toEqual(["newest", "new", "mid"]);
  });

  it("deletes a single session (clear) without touching the others", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession(
      makeSession("keep", "2026-09-24T10:00:00.000Z"),
    );
    await storage.saveConversationSession(
      makeSession("drop", "2026-09-24T11:00:00.000Z"),
    );

    await storage.deleteConversationSession("drop");

    expect(await storage.loadConversationSession("drop")).toBeUndefined();
    expect(await storage.loadConversationSession("keep")).toBeDefined();
    await db.conversationSessions.clear();
  });

  it("survives a simulated reload", async () => {
    await db.conversationSessions.clear();
    await storage.saveConversationSession(
      makeSession("durable", "2026-09-24T12:00:00.000Z"),
    );
    db.close();
    await db.open();
    const storage2 = new DexieStorageProvider();
    const restored = await storage2.loadConversationSession("durable");
    expect(restored?.messages[0].content).toBe("hello from durable");
    await db.conversationSessions.clear();
  });
});

// Issue #180: 「バックアップをダウンロード」の JSON に LLM の API キーが平文で
// 入っていた。書き出し時にキーを除外し、復元時は空キーを現行値で補完する。
describe("backup API key redaction (issue #180)", () => {
  const storage = new DexieStorageProvider();

  it("exportAll は API キーを平文で含めない", async () => {
    await db.settings.clear();
    await db.settings.put({
      id: 1,
      ...DEFAULT_SETTINGS,
      llmApiKey: "sk-secret-primary",
      llmFallbackApiKey: "sk-secret-fallback",
    });
    const data = (await storage.exportAll()) as { settings: Settings[] };
    expect(data.settings[0].llmApiKey).toBe("");
    expect(data.settings[0].llmFallbackApiKey).toBe("");
    expect(JSON.stringify(data)).not.toContain("sk-secret");
    await db.settings.clear();
  });

  it("importAll は空のキーを現在の設定値で補完する", async () => {
    await db.settings.clear();
    await db.settings.put({
      id: 1,
      ...DEFAULT_SETTINGS,
      llmApiKey: "keep-primary",
      llmFallbackApiKey: "keep-fallback",
    });
    await storage.importAll({
      settings: [
        {
          id: 1,
          ...DEFAULT_SETTINGS,
          llmApiKey: "",
          llmFallbackApiKey: "",
        },
      ],
    });
    const s = await storage.loadSettings();
    expect(s.llmApiKey).toBe("keep-primary");
    expect(s.llmFallbackApiKey).toBe("keep-fallback");
    await db.settings.clear();
  });

  it("importAll はバックアップに実際のキーが入っていればそれを優先する", async () => {
    await db.settings.clear();
    await db.settings.put({ id: 1, ...DEFAULT_SETTINGS, llmApiKey: "old" });
    await storage.importAll({
      settings: [{ id: 1, ...DEFAULT_SETTINGS, llmApiKey: "from-backup" }],
    });
    expect((await storage.loadSettings()).llmApiKey).toBe("from-backup");
    await db.settings.clear();
  });

  // Issue #342: 設定画面のアンマウント時保存は await されないため、直後に
  // ホームが loadSettings() すると 1 世代前の目標値を読んでいた。
  it("loadSettings は未完了の saveSettings を待って最新値を返す", async () => {
    await db.settings.clear();
    await storage.saveSettings({ dailyGoalWords: 10 });
    void storage.saveSettings({ dailyGoalWords: 25 }); // 画面離脱時と同じく await しない
    expect((await storage.loadSettings()).dailyGoalWords).toBe(25);
    await db.settings.clear();
  });

  it("連続した saveSettings が互いを上書きしない（直列化）", async () => {
    await db.settings.clear();
    await storage.saveSettings({ dailyGoalWords: 10, selfImproveEnabled: false });
    await Promise.all([
      storage.saveSettings({ dailyGoalWords: 25 }),
      storage.saveSettings({ selfImproveEnabled: true }),
    ]);
    const s = await storage.loadSettings();
    expect(s.dailyGoalWords).toBe(25);
    expect(s.selfImproveEnabled).toBe(true);
    await db.settings.clear();
  });
});
