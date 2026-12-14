import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ConversationScreen from "./ConversationScreen";
import type { AppState } from "../app/types";
import {
  CONVERSATION_RECORD_ID,
  DEFAULT_SETTINGS,
  type ConversationRecord,
  type ConversationSessionRecord,
  type Settings,
  type StorageProvider,
} from "../storage/types";

/**
 * Issue #245: 相手メッセージは語ごとにボタン分割されるため、本文全体は
 * 単一のテキストノードでなくなる。本文の一致はバブル要素の textContent で見る。
 * Issue #351: 吹き出し内に読み上げアイコン（🔊/🔇）が入るので、本文比較では落とす。
 */
function bubbleText(el: HTMLElement): string {
  return (el.textContent ?? "").replace(/[🔊🔇]/gu, "").trim();
}

function bubbleByText(text: string): HTMLElement {
  const bubbles = Array.from(
    document.querySelectorAll<HTMLElement>(".chat-bubble-wrap .card"),
  );
  const hit = bubbles.find((b) => bubbleText(b) === text);
  if (!hit) {
    throw new Error(
      `メッセージ本文が見つかりません: ${text}\n候補: ${JSON.stringify(
        bubbles.map(bubbleText),
      )}`,
    );
  }
  return hit;
}

/** 同じ本文の吹き出しが何個あるか（語分割後も textContent で数える） */
function countBubblesByText(text: string): number {
  return Array.from(
    document.querySelectorAll<HTMLElement>(".chat-bubble-wrap .card"),
  ).filter((b) => bubbleText(b) === text).length;
}

// Issue #147: 話題プリセットを押したときに「LLM へ何を送ったか」を検証したいので
// requestLlmChat だけ差し替える（providersFromSettings 等は本物を使う）。
const { requestLlmChatMock } = vi.hoisted(() => ({
  requestLlmChatMock: vi.fn(),
}));
vi.mock("../domain/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../domain/llm")>();
  return { ...actual, requestLlmChat: requestLlmChatMock };
});

/**
 * issue #138: 会話ログが ConversationScreen のローカル state だけだったため、
 * タブ離脱（アンマウント）やリロードで丸ごと消えていた。直近1セッションを
 * IndexedDB に退避して戻ってきたら復元する、という挙動をここで固定する。
 */
function makeStorage(
  saved?: ConversationRecord,
  verified = false,
  sessionRecords: ConversationSessionRecord[] = [],
  // Issue #274: 話題の永続は設定（conversationTopicId）に移ったので、
  // アンマウント→再マウントをまたいで設定を持ち回れるようにする。
  settingsOverrides: Partial<Settings> = {},
) {
  const saveConversation = vi.fn(async (_record: ConversationRecord) => {});
  const deleteConversation = vi.fn(async () => {});
  // Issue #148: セッション単位の保存（in-memory のストアで読み書きを模す）
  const sessionStore = [...sessionRecords];
  const saveConversationSession = vi.fn(
    async (record: ConversationSessionRecord) => {
      const i = sessionStore.findIndex((r) => r.id === record.id);
      if (i >= 0) sessionStore[i] = record;
      else sessionStore.push(record);
    },
  );
  const deleteConversationSession = vi.fn(async (id: string) => {
    const i = sessionStore.findIndex((r) => r.id === id);
    if (i >= 0) sessionStore.splice(i, 1);
  });
  // 接続テスト成功済みの設定にすると入力欄がアンロックされる（issue #130）
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...(verified
      ? { llmVerifiedEndpoint: DEFAULT_SETTINGS.llmApiEndpoint }
      : {}),
    ...settingsOverrides,
  };
  const saveSettings = vi.fn(async (patch: Partial<Settings>) => {
    Object.assign(settings, patch);
  });
  const storage = {
    loadSettings: vi.fn(async () => ({ ...settings })),
    saveSettings,
    loadConversation: vi.fn(async () => saved),
    saveConversation,
    deleteConversation,
    // Issue #186 のテスト用: 抽出した語の保存先
    saveUserDeck: vi.fn(async () => {}),
    listConversationSessions: vi.fn(async () =>
      [...sessionStore]
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .map((r) => ({
          id: r.id,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          turns: r.messages.filter((m) => m.role === "user").length,
          preview: r.messages.find((m) => m.role === "user")?.content ?? "",
          // Issue #248: 一覧に話題を出すため、本実装と同じく topicId を返す
          topicId: r.topicId ?? null,
        })),
    ),
    loadConversationSession: vi.fn(async (id: string) =>
      sessionStore.find((r) => r.id === id),
    ),
    saveConversationSession,
    deleteConversationSession,
  } as unknown as StorageProvider;
  return {
    storage,
    saveConversation,
    deleteConversation,
    saveConversationSession,
    deleteConversationSession,
    saveSettings,
    settings,
    sessionStore,
  };
}

function makeState(): AppState {
  return { decks: [], screen: { name: "conversation" } } as unknown as AppState;
}

beforeEach(() => {
  vi.restoreAllMocks();
  requestLlmChatMock.mockReset();
  // jsdom には scrollIntoView が無い（ConversationScreen が自動スクロールする）
  Element.prototype.scrollIntoView = vi.fn();
});

describe("ConversationScreen (issue #138)", () => {
  it("退避された会話ログを復元し、復元したことを知らせる", async () => {
    const { storage } = makeStorage({
      id: CONVERSATION_RECORD_ID,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "Hi! How are you?",
          createdAt: "2026-09-27T12:00:00.000Z",
        },
        {
          id: "m2",
          role: "assistant",
          content: "I'm good, thanks!",
          createdAt: "2026-09-27T12:00:01.000Z",
        },
      ],
      draft: "typed but not sent",
      updatedAt: "2026-09-27T12:00:02.000Z",
    });

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await waitFor(() => expect(bubbleByText("Hi! How are you?")).toBeTruthy());
    expect(bubbleByText("I'm good, thanks!")).toBeTruthy();
    // 空状態の案内は出ない（復元できているので）
    expect(
      screen.queryByText("英語でメッセージを送って会話を始めましょう！"),
    ).toBeNull();
    // 下書きも戻る
    expect(screen.getByRole("textbox")).toHaveValue("typed but not sent");
    // 黙って復元しない
    expect(screen.getByText(/前回の会話を復元しました/)).toBeTruthy();
  });

  it("会話ログを退避する（タブを離れても消えない）", async () => {
    const { storage, saveConversationSession } = makeStorage(undefined, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    // 設定の読み込みは非同期。入力欄のアンロックを待ってから打つ
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).not.toBeDisabled());
    await user.type(input, "Hello there");

    await waitFor(() =>
      expect(saveConversationSession).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: "Hello there",
        }),
      ),
    );
    // 復元前の空ログで保存を上書きしていないこと（呼び出しは入力ぶんだけ）
    expect(storage.loadConversation).toHaveBeenCalled();
  });

  it("クリアしたときは退避ログも消す（次に開いても復活しない）", async () => {
    const { storage, deleteConversation, deleteConversationSession } =
      makeStorage(undefined, false, [
        {
          id: "sess-1",
          messages: [
            {
              id: "m1",
              role: "user",
              content: "Hi!",
              createdAt: "2026-09-27T12:00:00.000Z",
            },
          ],
          draft: "",
          createdAt: "2026-09-27T12:00:00.000Z",
          updatedAt: "2026-09-27T12:00:00.000Z",
        },
      ]);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    expect(await screen.findByText("Hi!")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "クリア" }));

    // Issue #150: 標準 confirm をやめてアプリ内モーダルで確認するようになった。
    // モーダルが出るまでは何も消えない。
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(deleteConversationSession).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "削除する" }));

    // 消えるのは表示中のセッションだけ（issue #148）
    expect(deleteConversationSession).toHaveBeenCalledWith("sess-1");
    expect(deleteConversation).toHaveBeenCalledWith();
    // Issue #175: 未設定なので「始めましょう」ではなく「まず設定」を出す
    expect(
      await screen.findByText(/会話を始めるには、まず上の警告/),
    ).toBeTruthy();
  });

  it("クリアの確認をキャンセルしたらログは消えない（#150）", async () => {
    const { storage, deleteConversation } = makeStorage({
      id: CONVERSATION_RECORD_ID,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "Hi!",
          createdAt: "2026-09-27T12:00:00.000Z",
        },
      ],
      draft: "",
      updatedAt: "2026-09-27T12:00:00.000Z",
    });
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    expect(await screen.findByText("Hi!")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "クリア" }));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    expect(deleteConversation).not.toHaveBeenCalled();
    expect(bubbleByText("Hi!")).toBeTruthy();
  });
});

/**
 * Issue #147: 会話の入口がフリーチャットだけだと毎回ネタを自分で振ることになる
 * （ペルソナ aki）。話題プリセットから「相手がリードする」会話を始められること、
 * 会話中でも話題を切り替えられることをここで固定する。
 */
describe("ConversationScreen (issue #147 話題の入口)", () => {
  const savedLog: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "Hi!",
        createdAt: "2026-09-27T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Hello!",
        createdAt: "2026-09-27T12:00:01.000Z",
      },
    ],
    draft: "",
    updatedAt: "2026-09-27T12:00:02.000Z",
  };

  it("空状態に話題プリセットが出て、押すと相手役つきで会話が始まる", async () => {
    requestLlmChatMock.mockResolvedValue({
      content: "Nice! What places have you been to?",
      providerId: "primary",
      providerLabel: "プライマリ",
    });
    const { storage } = makeStorage(undefined, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    expect(await screen.findByText("今日は何を話す？")).toBeTruthy();
    // ペルソナが名指しした 4 つの入口 + #352 の仕事英語の次の段
    for (const id of [
      "gaming",
      "travel",
      "work",
      "selfintro",
      "meeting",
      "progress",
      "request",
    ]) {
      expect(screen.getByTestId(`topic-preset-${id}`)).toBeTruthy();
    }

    await user.click(screen.getByTestId("topic-preset-travel"));

    // Issue #159: 話題の選択は「学習者が打った発言」ではない。中央の注記行として
    // 残り、打っていない英語が自分のバブルには入らない。
    expect(
      await screen.findByText("— 話題「✈️ 旅行」で会話を開始 —"),
    ).toBeTruthy();
    expect(screen.queryByText(/I'm thinking about my next trip/)).toBeNull();
    // 相手の返事は来る（issue #245 で本文は語単位に分割されるため textContent で見る）
    await waitFor(() =>
      expect(bubbleByText("Nice! What places have you been to?")).toBeTruthy(),
    );

    // system プロンプトに選んだ話題（相手役・進め方）が載っている
    const call = requestLlmChatMock.mock.calls[0][0];
    const system = call.messages.find(
      (m: { role: string }) => m.role === "system",
    );
    expect(system.content).toContain("Topic mode: 旅行");
    expect(system.content).toContain("well-travelled friend");
    // 注記行は表示用の日本語ではなく、LLM への英語指示として送られる
    expect(
      call.messages.some(
        (m: { role: string; content: string }) =>
          m.role === "system" && m.content.includes("[Topic start]"),
      ),
    ).toBe(true);
  });

  // Issue #248: 話題を切り替えたら、前の話題の履歴を積み上げずに新しい
  // セッションを始める（今の会話は「過去のセッション」に残す）。
  it("会話中に話題を切り替えると新しいセッションになる（#248）", async () => {
    requestLlmChatMock.mockResolvedValue({
      content: "Sure, how's your week going?",
      providerId: "primary",
      providerLabel: "プライマリ",
    });
    const { storage, sessionStore } = makeStorage(savedLog, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    expect(await screen.findByText("Hi!")).toBeTruthy();
    const workChip = await screen.findByTestId("topic-switch-work");
    expect(workChip.getAttribute("aria-pressed")).toBe("false");

    await user.click(workChip);

    await waitFor(() =>
      expect(workChip.getAttribute("aria-pressed")).toBe("true"),
    );
    // 新しいセッションの開始なので「切り替え」ではなく「開始」の注記になる
    expect(
      await screen.findByText("— 話題「💼 仕事の雑談」で会話を開始 —"),
    ).toBeTruthy();
    expect(
      screen.queryByText("— 話題を「💼 仕事の雑談」に切り替え —"),
    ).toBeNull();
    // 前の話題の往復はこのスレッドから消える（過去のセッション側に残る）
    expect(screen.queryByText("Hi!")).toBeNull();
    expect(screen.getByText(/話題: 💼 仕事の雑談/)).toBeTruthy();

    const call = requestLlmChatMock.mock.calls[0][0];
    const system = call.messages.find(
      (m: { role: string }) => m.role === "system",
    );
    expect(system.content).toContain("Topic mode: 仕事の雑談");
    // 切替も LLM には system 指示として渡る（user 発言にはならない）
    expect(
      call.messages.some(
        (m: { role: string; content: string }) =>
          m.role === "system" && m.content.includes("[Topic start]"),
      ),
    ).toBe(true);
    // 前の話題の履歴は LLM に渡さない
    expect(
      call.messages.some(
        (m: { role: string; content: string }) => m.content === "Hi!",
      ),
    ).toBe(false);

    // 今の会話は前の話題のまま退避される
    const archived = sessionStore.find((r) =>
      r.messages.some((m) => m.content === "Hi!"),
    );
    expect(archived).toBeTruthy();
    expect(
      archived?.messages.some((m) => m.content.includes("で会話を開始")),
    ).toBe(false);
    // Issue #274: 新しい話題の側は0往復なのでセッションを作らない（枠を食わない）
    expect(
      sessionStore.some(
        (r) =>
          r.id !== archived?.id &&
          r.messages.some((m) => m.content.includes("で会話を開始")),
      ),
    ).toBe(false);
    // 黙って消えない: 保存したことと切り替え先を一言で出す
    expect(
      screen.getByText(
        /前の会話は「🕘 過去のセッション」に保存しました。話題「💼 仕事の雑談」に切り替えます。/,
      ),
    ).toBeTruthy();
  });

  // Issue #173: #167 では「理由を出す」だけだったが、チップは有効に見えたまま
  // 押しても無反応で、同じ画面の入力欄（disabled + 理由）と状態表示がバラバラ
  // だった。#173 に従い未設定時のチップは disabled にする。
  it("設定が未完了なら話題チップは disabled で、押しても選択状態にならない（#173）", async () => {
    const { storage } = makeStorage(savedLog, false);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const gamingChip = await screen.findByTestId("topic-switch-gaming");
    expect((gamingChip as HTMLButtonElement).disabled).toBe(true);

    await user.click(gamingChip);

    // 押しても「選べた」と誤解させない（見出しは切り替わらない）
    expect(gamingChip.getAttribute("aria-pressed")).toBe("false");
    expect(requestLlmChatMock).not.toHaveBeenCalled();
  });

  // Issue #167: 未設定時の話題チップが「無反応なのに見出しだけ変わる」のを、
  // 押せない理由の明示で解消する。
  it("設定未完了のときは話題チップの近くに理由を出す（#167）", async () => {
    const { storage } = makeStorage(savedLog, false);
    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const gamingChip = await screen.findByTestId("topic-switch-gaming");
    expect(gamingChip.getAttribute("title")).toBe(
      "先に設定（APIエンドポイント）が必要です",
    );
    // Issue #175: 理由は画面内の警告カードに一本化した（チップ下の重複警告は廃止）
    expect(
      screen.getByText(/保存されているエンドポイントが初期値/),
    ).toBeTruthy();
  });

  // Issue #173: 空ログでは「話題:」見出しが無いので、プリセットを押しても画面に
  // 何も起きないのに押せて見えていた（#167 の症状の再発）。未設定なら disabled に。
  it("設定未完了なら空状態の話題プリセットも disabled（#173）", async () => {
    const { storage } = makeStorage(undefined, false);
    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const preset = await screen.findByTestId("topic-preset-travel");
    expect((preset as HTMLButtonElement).disabled).toBe(true);
    // Issue #175: チップ下の重複警告をやめ、「まず設定」の案内に一本化
    expect(screen.getByText(/会話を始めるには、まず上の警告/)).toBeTruthy();
  });
});

describe("ConversationScreen (issue #157)", () => {
  const savedLog: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "Hi! How are you?",
        createdAt: "2026-09-27T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Doing great — you?",
        createdAt: "2026-09-27T12:00:01.000Z",
      },
    ],
    draft: "",
    updatedAt: "2026-09-27T12:00:02.000Z",
  };

  it("Enter送信の後も入力欄は有効でフォーカスが残る（クリックし直し不要）", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "Nice!" });
    const { storage } = makeStorage(savedLog, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).not.toBeDisabled());
    await user.click(input);
    await user.type(input, "Let's talk about games{Enter}");

    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalledTimes(1));
    // 返事が返った後も入力欄は有効のまま（disabled になるとフォーカスが外れる）
    await waitFor(() => expect(input).not.toBeDisabled());
    expect(document.activeElement).toBe(input);
  });

  it("送信中に Enter を連打しても二重送信しない", async () => {
    let resolveChat: ((v: { content: string }) => void) | undefined;
    requestLlmChatMock.mockImplementation(
      () =>
        new Promise<{ content: string }>((resolve) => {
          resolveChat = resolve;
        }),
    );
    const { storage } = makeStorage(savedLog, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).not.toBeDisabled());
    await user.click(input);
    await user.type(input, "Hello{Enter}");
    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalledTimes(1));

    // 送信中の Enter は無視される（入力欄は有効なままだが多重送信しない）
    await user.type(input, "second{Enter}");
    expect(requestLlmChatMock).toHaveBeenCalledTimes(1);

    resolveChat?.({ content: "ok" });
    await waitFor(() => expect(input).not.toBeDisabled());
  });
});

/**
 * Issue #166: 失敗した送信を「再送」すると、自分の発言がログに二重に残り、
 * エラーカードも居座っていた。再送は「失敗した1件を置き換える」であってほしい。
 */
describe("ConversationScreen (issue #166 再送の置き換え)", () => {
  it("再送で自分の発言が二重にならず、エラーカードも残らない", async () => {
    requestLlmChatMock
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce({ content: "Nice!" });
    const { storage } = makeStorage(undefined, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).not.toBeDisabled());
    await user.click(input);
    await user.type(input, "RETRY-REPRO-1{Enter}");

    // 1回目は失敗 → エラーカードと再送ボタンが出る
    const retry = await screen.findByText("再送");
    expect(countBubblesByText("RETRY-REPRO-1")).toBe(1);

    // 再送（今回は成功）
    await user.click(retry);
    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(bubbleByText("Nice!")).toBeTruthy());

    // 自分の発言は1つだけ・エラーカードは消えている
    expect(countBubblesByText("RETRY-REPRO-1")).toBe(1);
    expect(screen.queryByText(/LLM応答がありません/)).toBeNull();
  });
});

/**
 * Issue #169: ショートカット一覧に「Shift+Enter 改行」とあるのに、入力欄が
 * 1行の <input> で改行できなかった。複数行 textarea にして Enter=送信 /
 * Shift+Enter=改行 を成立させる。
 */
describe("ConversationScreen (issue #169 改行)", () => {
  it("入力欄は複数行 textarea で、Shift+Enter は改行・Enter は送信", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "ok" });
    const { storage } = makeStorage(undefined, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    expect(input.tagName).toBe("TEXTAREA");
    await waitFor(() => expect(input).not.toBeDisabled());
    await user.click(input);
    await user.type(input, "line one{Shift>}{Enter}{/Shift}line two");

    // Shift+Enter で改行が入り、送信はされない
    expect(input.value).toBe("line one\nline two");
    expect(requestLlmChatMock).not.toHaveBeenCalled();
  });
});

/**
 * Issue #372: 設定未完了のとき入力欄を disabled にしていたため、クリックしても
 * フォーカスが body に残り、打ち始めた "h" がホーム遷移のショートカットとして
 * 発火して画面が飛んでいた。readOnly にしてフォーカスと打鍵を入力欄が受ける。
 */
describe("ConversationScreen (issue #372 未設定の入力欄)", () => {
  it("設定未完了でも入力欄はフォーカスを受けて打鍵を飲み込む（disabled にしない）", async () => {
    const { storage } = makeStorage(undefined, false);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    await waitFor(() => expect(input.readOnly).toBe(true));
    // disabled だとフォーカスできずショートカット抑止が効かない
    expect(input).not.toBeDisabled();

    await user.click(input);
    expect(document.activeElement).toBe(input);

    await user.keyboard("h");
    // 打鍵は入力欄に残らず、画面側のショートカットにも漏れない
    expect(input.value).toBe("");
  });
});

/**
 * Issue #158: 話題は ConversationScreen のローカル state だけだったため、
 * 会話タブを離れて戻る（アンマウント→再マウント）たびに「フリー」へ戻り、
 * また自分でネタを振る羽目になっていた。会話ログと一緒に話題も退避・復元する。
 */
describe("ConversationScreen (issue #158 話題の保持)", () => {
  const savedWithTopic: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "Hi!",
        createdAt: "2026-09-27T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Hello!",
        createdAt: "2026-09-27T12:00:01.000Z",
      },
    ],
    draft: "",
    topicId: "gaming",
    updatedAt: "2026-09-27T12:00:02.000Z",
  };

  it("退避された話題を復元し、復元通知に話題名を出す", async () => {
    const { storage } = makeStorage(savedWithTopic, true);

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    expect(await screen.findByText("Hi!")).toBeTruthy();
    // 会話中の話題バーが復元した話題で選択状態になっている
    const gamingChip = await screen.findByTestId("topic-switch-gaming");
    await waitFor(() =>
      expect(gamingChip.getAttribute("aria-pressed")).toBe("true"),
    );
    // 黙って復元しない（どの話題で戻ったかも分かる）
    expect(screen.getByText(/前回の会話を復元しました（話題:/)).toBeTruthy();
  });

  // Issue #274: 話題を選んだだけ（0往復）でセッションを1枠使っていた。
  // セッションは「1往復以上話した会話」だけ残し、話題そのものは設定に持たせる。
  it("話題を選んだだけではセッションを作らない（0往復の枠を食わない #274）", async () => {
    const { storage, saveConversationSession, saveSettings } = makeStorage(
      { ...savedWithTopic, topicId: null },
      // Issue #173: 未設定だとチップが disabled になる。このテストの主題は
      // 話題の扱い（#158 / #274）なので、設定済み＝チップが押せる状態で検証する。
      true,
    );
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const gamingChip = await screen.findByTestId("topic-switch-gaming");
    await user.click(gamingChip);

    // 話題は設定側に残る（次に開いたときの復元はこちらで担保する）
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        conversationTopicId: "gaming",
      }),
    );
    // 学習者の発言が無いセッションは1件も保存されない（0往復の枠を食わない）
    expect(
      saveConversationSession.mock.calls.every(
        ([record]) =>
          record.messages.filter((m) => m.role === "user").length > 0,
      ),
    ).toBe(true);
    expect(
      saveConversationSession.mock.calls.every(
        ([record]) =>
          !record.messages.some((m) => m.content.includes("で会話を開始")),
      ),
    ).toBe(true);
  });

  it("タブを離れて戻っても選んだ話題が残る（アンマウント→再マウント）", async () => {
    // 1回目のマウントで話題を選び、設定（conversationTopicId）に残った内容を
    // 2回目のマウントへ持ち回る（#274: 0往復のセッションは作らない）。
    const first = makeStorage({ ...savedWithTopic, topicId: null }, true);
    const user = userEvent.setup();

    const view = render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={first.storage}
      />,
    );
    const gamingChip = await screen.findByTestId("topic-switch-gaming");
    await user.click(gamingChip);
    await waitFor(() =>
      expect(gamingChip.getAttribute("aria-pressed")).toBe("true"),
    );
    await waitFor(() =>
      expect(first.settings.conversationTopicId).toBe("gaming"),
    );
    view.unmount();

    // 2回目はタブに戻ってきた想定（同じ設定を持った端末で開き直す）
    const second = makeStorage({ ...savedWithTopic, topicId: null }, true, [], {
      conversationTopicId: "gaming",
    });
    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={second.storage}
      />,
    );

    const restoredChip = await screen.findByTestId("topic-switch-gaming");
    await waitFor(() =>
      expect(restoredChip.getAttribute("aria-pressed")).toBe("true"),
    );
    // 「フリー」に戻っていない
    expect(screen.queryByText("話題: フリー")).toBeNull();
  });
});

/**
 * Issue #148: 保存が「直近1セッション」の1スロットだけで、新しい会話を始めると
 * 前のログが残らなかった（昨日の続きができない）。直近3セッションを残し、
 * 日付つきの一覧から選んで読み込めることをここで固定する。
 */
describe("ConversationScreen (issue #148 複数セッション)", () => {
  const olderSession: ConversationSessionRecord = {
    id: "sess-old",
    messages: [
      {
        id: "o1",
        role: "user",
        content: "What did you do last weekend?",
        createdAt: "2026-09-25T10:00:00.000Z",
      },
      {
        id: "o2",
        role: "assistant",
        content: "I played some games!",
        createdAt: "2026-09-25T10:00:01.000Z",
      },
    ],
    draft: "",
    createdAt: "2026-09-25T10:00:00.000Z",
    updatedAt: "2026-09-25T10:05:00.000Z",
  };

  const latestSession: ConversationSessionRecord = {
    id: "sess-new",
    messages: [
      {
        id: "n1",
        role: "user",
        content: "Hi, I'm back!",
        createdAt: "2026-09-27T09:00:00.000Z",
      },
    ],
    draft: "typing again",
    createdAt: "2026-09-27T09:00:00.000Z",
    updatedAt: "2026-09-27T09:10:00.000Z",
  };

  it("最新セッションを復元し、トーストは『直近3セッション』を正直に出す", async () => {
    const { storage } = makeStorage(undefined, false, [
      olderSession,
      latestSession,
    ]);

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await waitFor(() => expect(bubbleByText("Hi, I'm back!")).toBeTruthy());
    // 古いセッションは（まだ）表示されない
    expect(screen.queryByText("What did you do last weekend?")).toBeNull();
    // 文言が「直近1セッション分」のままになっていない
    expect(screen.getByText(/直近3セッションまで/)).toBeTruthy();
    expect(screen.queryByText(/直近1セッション分/)).toBeNull();
  });

  it("過去のセッションを開いて古いログに切り替えられる（日付つき）", async () => {
    const { storage } = makeStorage(undefined, false, [
      olderSession,
      latestSession,
    ]);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await waitFor(() => expect(bubbleByText("Hi, I'm back!")).toBeTruthy());
    await user.click(screen.getByTestId("open-session-picker"));

    // 一覧に両方のセッションが出る（往復数つき）
    expect(screen.getByTestId("session-item-sess-old")).toBeTruthy();
    expect(screen.getByTestId("session-item-sess-new")).toBeTruthy();
    // 一覧には往復数も出る（両方とも 1 往復）
    expect(screen.getAllByText("1往復")).toHaveLength(2);

    await user.click(screen.getByTestId("session-item-sess-old"));

    await waitFor(() =>
      expect(bubbleByText("What did you do last weekend?")).toBeTruthy(),
    );
    // 切り替え後は一覧が閉じる
    expect(screen.queryByTestId("session-picker")).toBeNull();
  });

  // Issue #248: 話題ごとにセッションが分かれるので、一覧でも「先週の旅行の回」
  // を選べるよう、各回に話題を出す。
  it("セッション一覧に話題を出す（#248）", async () => {
    const { storage } = makeStorage(undefined, false, [
      { ...olderSession, topicId: "gaming" },
      { ...latestSession, topicId: "travel" },
    ]);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await waitFor(() => expect(bubbleByText("Hi, I'm back!")).toBeTruthy());
    await user.click(screen.getByTestId("open-session-picker"));

    const oldTopic = screen.getByTestId("session-topic-sess-old");
    expect(oldTopic.textContent).toContain("ゲーム");
    const newTopic = screen.getByTestId("session-topic-sess-new");
    expect(newTopic.textContent).toContain("旅行");
  });

  it("旧テーブル（固定キー latest）のログをセッションとして引き継ぐ", async () => {
    // sessions は空、旧テーブルだけにログがある状態（#156 の保存層だけ入った状態）
    const { storage, saveConversationSession } = makeStorage(
      {
        id: CONVERSATION_RECORD_ID,
        messages: [
          {
            id: "l1",
            role: "user",
            content: "Legacy log here",
            createdAt: "2026-09-24T10:00:00.000Z",
          },
        ],
        draft: "",
        updatedAt: "2026-09-24T10:00:00.000Z",
      },
      true,
    );

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await waitFor(() => expect(bubbleByText("Legacy log here")).toBeTruthy());
    expect(screen.getByText(/前回の会話を復元しました/)).toBeTruthy();
    // 復元後に新しいセッションとして退避され直す（旧→新の移行）
    await waitFor(() =>
      expect(saveConversationSession).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ content: "Legacy log here" }),
          ]),
        }),
      ),
    );
  });
});

/**
 * Issue #186: 会話から抽出した語が3件以下のとき、「今すぐ学習」がクイズ画面へ
 * 飛んで「クイズがありません」の行き止まりになっていた。4語未満ならフラッシュ
 * カードへフォールバックする（デッキ画面からの導線と同じ挙動）。
 */
describe("ConversationScreen (issue #186 抽出後の導線)", () => {
  const convo: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "They use a lot of slang in voice chat.",
        createdAt: "2026-10-13T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Yeah, gamers love slang.",
        createdAt: "2026-10-13T12:00:01.000Z",
      },
      {
        id: "m3",
        role: "user",
        content: "I didn't know that word.",
        createdAt: "2026-10-13T12:00:02.000Z",
      },
    ],
    draft: "",
    topicId: null,
    updatedAt: "2026-10-13T12:00:03.000Z",
  };

  const extractJson = (n: number) =>
    JSON.stringify({
      items: Array.from({ length: n }, (_, i) => ({
        type: "vocabulary",
        term: `word${i}`,
        reading: `ワード${i}`,
        meaning: `意味${i}`,
        example: `Example ${i}.`,
        partOfSpeech: "noun",
      })),
    });

  async function extractAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", { name: /この会話から学ぶ/ }),
    );
    const saveButton = await screen.findByRole("button", {
      name: /件をデッキに追加/,
    });
    await user.click(saveButton);
  }

  it("抽出が3件ならカードへ送り、クイズの閾値を添える", async () => {
    requestLlmChatMock.mockResolvedValue({ content: extractJson(3) });
    const { storage } = makeStorage(convo, true);
    const dispatch = vi.fn();
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={dispatch}
        storage={storage}
      />,
    );

    await extractAndSave(user);

    const studyNow = await screen.findByTestId("conversation-study-now");
    expect(studyNow.textContent).toContain("カードで見る");
    expect(screen.getByText(/クイズは4語から/)).toBeTruthy();

    await user.click(studyNow);
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: {
        name: "flash",
        deckId: expect.any(String),
        lessonId: expect.any(String),
      },
    });
  });

  it("抽出が4件以上なら今までどおりクイズへ送る", async () => {
    requestLlmChatMock.mockResolvedValue({ content: extractJson(5) });
    const { storage } = makeStorage(convo, true);
    const dispatch = vi.fn();
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={dispatch}
        storage={storage}
      />,
    );

    await extractAndSave(user);

    const studyNow = await screen.findByTestId("conversation-study-now");
    expect(studyNow.textContent).toContain("今すぐ学習");

    await user.click(studyNow);
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: {
        name: "quiz",
        deckId: expect.any(String),
        lessonId: expect.any(String),
      },
    });
  });
});

// Issue #234: 会話中に詰まったときのヒント。押したときだけ出し、押すと入力欄に入る。
describe("ConversationScreen (issue #234 ヒント)", () => {
  const convo: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "I played Hollow Knight yesterday.",
        createdAt: "2026-10-29T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Nice! What part are you at right now?",
        createdAt: "2026-10-29T12:00:01.000Z",
      },
    ],
    draft: "",
    updatedAt: "2026-10-29T12:00:02.000Z",
  };

  it("💡 を押すと候補が出て、押すと入力欄に入る（送信はしない）", async () => {
    requestLlmChatMock.mockResolvedValue({
      content: '["I am at the boss.", "It is hard but fun."]',
    });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const hintButton = await screen.findByTestId("conversation-hint");
    // 押す前は候補が出ていない（答えを見せない）
    expect(screen.queryByText("I am at the boss.")).toBeNull();

    await waitFor(() => expect(hintButton).not.toBeDisabled());
    await user.click(hintButton);

    const chip = await screen.findByText("I am at the boss.");
    await user.click(chip);

    expect(screen.getByRole("textbox")).toHaveValue("I am at the boss.");
    // 候補は消えるが、勝手に送信はしない
    expect(screen.queryByText("It is hard but fun.")).toBeNull();
  });

  it("LLM が候補を返さないときは案内を出す", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "no idea" });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const hintButton = await screen.findByTestId("conversation-hint");
    await waitFor(() => expect(hintButton).not.toBeDisabled());
    await user.click(hintButton);

    expect(await screen.findByText(/ヒントを作れませんでした/)).toBeTruthy();
  });
});

describe("ConversationScreen (issue #245 会話中に語を引く)", () => {
  const PARTNER_LINE =
    "Nice! I play a lot of Apex too. What Legend do you usually pick, and what makes that playstyle fun for you?";
  const USER_LINE = "I play Apex.";

  function renderWithPartnerLine(decks: unknown[] = []) {
    const { storage } = makeStorage(
      {
        id: CONVERSATION_RECORD_ID,
        messages: [
          {
            id: "m1",
            role: "user",
            content: "I play Apex.",
            createdAt: "2026-11-03T12:00:00.000Z",
          },
          {
            id: "m2",
            role: "assistant",
            content: PARTNER_LINE,
            createdAt: "2026-11-03T12:00:01.000Z",
          },
        ],
        draft: "",
        updatedAt: "2026-11-03T12:00:02.000Z",
      },
      true,
    );
    const state = { ...makeState(), decks } as unknown as AppState;
    const dispatch = vi.fn();
    render(
      <ConversationScreen
        state={state}
        dispatch={dispatch}
        storage={storage}
      />,
    );
    return { storage, dispatch };
  }

  it("相手メッセージの語がボタンになり、タップで意味を引いてデッキに追加できる", async () => {
    requestLlmChatMock.mockResolvedValue({
      content:
        '{"term":"playstyle","reading":"pleɪ-staɪl","meaning":"立ち回り・プレイの型","example":"My playstyle is aggressive.","exampleJa":"私の立ち回りは攻撃的です。","partOfSpeech":"noun"}',
    });
    const { storage, dispatch } = renderWithPartnerLine();
    const user = userEvent.setup();
    await waitFor(() => expect(bubbleByText(PARTNER_LINE)).toBeTruthy());

    await user.click(await screen.findByTestId("lookup-word-playstyle"));

    // 何語を聞いたか（文脈つきで1語だけ）LLM に渡している
    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalledTimes(1));
    const prompt = requestLlmChatMock.mock.calls[0][0].messages[0]
      .content as string;
    expect(prompt).toContain("playstyle");
    expect(prompt).toContain(PARTNER_LINE);

    expect(await screen.findByText("立ち回り・プレイの型")).toBeTruthy();
    expect(screen.getByText("/pleɪ-staɪl/")).toBeTruthy();
    expect(screen.getByText("名詞")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "＋ デッキに追加" }));

    await waitFor(() => expect(storage.saveUserDeck).toHaveBeenCalled());
    const calls = (
      storage.saveUserDeck as unknown as {
        mock: { calls: unknown[][] };
      }
    ).mock.calls;
    const saved = calls[0][0] as {
      deckId: string;
      deck: { lessons: { words: { term: string }[] }[] };
    };
    expect(saved.deckId).toBe("conversation-extract");
    expect(saved.deck.lessons[0].words[0].term).toBe("playstyle");
    expect(
      await screen.findByRole("button", { name: "✓ デッキに追加しました" }),
    ).toBeTruthy();

    // Issue #344: 追加直後に「どのデッキに入ったか」と、そこへ行く導線を出す
    const note = await screen.findByTestId("word-popover-added-note");
    expect(note).toHaveTextContent("会話から抽出");
    await user.click(screen.getByRole("button", { name: "デッキを見る" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: {
        name: "deckHome",
        deckId: "conversation-extract",
        // Issue #344: 追加した語のカードまで移動する
        focusWordId: expect.any(String),
      },
    });
  });

  it("既存デッキにある語は LLM を呼ばずに意味を出す", async () => {
    renderWithPartnerLine([
      {
        schemaVersion: "1.0",
        deckId: "gaming-basics",
        level: "intermediate",
        title: "ゲーム基礎",
        lessons: [
          {
            lessonId: "l1",
            title: "基礎",
            words: [
              {
                wordId: "legend-0",
                term: "Legend",
                reading: "ˈledʒənd",
                meaning: "（ゲーム）操作キャラクター",
                examples: [
                  {
                    en: "Which Legend do you main?",
                    ja: "どのレジェンドを使ってる？",
                  },
                ],
                partOfSpeech: "noun",
              },
            ],
            quizzes: [],
          },
        ],
      },
    ]);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("lookup-word-legend"));

    expect(await screen.findByText("（ゲーム）操作キャラクター")).toBeTruthy();
    expect(screen.getByText(/既存デッキ「ゲーム基礎」にあります/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "✓ 追加済み" })).toBeDisabled();
    expect(requestLlmChatMock).not.toHaveBeenCalled();
  });

  it("同じ語をもう一度押すと閉じる（開閉トグル）", async () => {
    requestLlmChatMock.mockResolvedValue({
      content:
        '{"term":"Legend","meaning":"操作キャラ","example":"","partOfSpeech":"noun"}',
    });
    renderWithPartnerLine();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("lookup-word-legend"));
    expect(await screen.findByTestId("word-popover")).toBeTruthy();

    await user.click(screen.getByTestId("lookup-word-legend"));
    await waitFor(() =>
      expect(screen.queryByTestId("word-popover")).toBeNull(),
    );
  });

  it("語の意味が JSON で返らないときはエラーを出す（壊れた語義を保存しない）", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "Legend is a hero." });
    renderWithPartnerLine();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("lookup-word-legend"));

    expect(await screen.findByText(/意味を読み取れませんでした/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "＋ デッキに追加" }),
    ).toBeNull();
  });

  // Issue #283: 自分の吹き出しにはボタンが1個も無く、自分の言い方を耳で
  // 確認できなかった。相手と同じく読み上げ・語引きの両方を出す。
  it("自分の発言にも読み上げボタンが付く", async () => {
    renderWithPartnerLine();

    await waitFor(() => expect(bubbleByText(USER_LINE)).toBeTruthy());
    const userBubble = bubbleByText(USER_LINE).closest(
      ".chat-bubble-wrap",
    ) as HTMLElement;
    const own = within(userBubble).getByTestId("speak-button");
    // Issue #351: 読み上げは吹き出し内のアイコン。文字ラベルは出さない。
    expect(own.getAttribute("aria-label")).toBe("読み上げ");
    expect(own.textContent).not.toContain("読み上げ");

    // 相手の吹き出しのボタンも残っている（自分の分だけ増える）
    const assistantBubble = bubbleByText(PARTNER_LINE).closest(
      ".chat-bubble-wrap",
    ) as HTMLElement;
    expect(within(assistantBubble).getByTestId("speak-button")).toBeTruthy();
  });

  it("自分の発言の語もタップで意味を引ける（文脈には自分の文を渡す）", async () => {
    requestLlmChatMock.mockResolvedValue({
      content:
        '{"term":"Apex","reading":"ˈeɪpeks","meaning":"エーペックス（ゲーム名）","example":"I play Apex.","exampleJa":"エーペックスをやっています。","partOfSpeech":"noun"}',
    });
    renderWithPartnerLine();
    const user = userEvent.setup();

    await waitFor(() => expect(bubbleByText(USER_LINE)).toBeTruthy());
    const userBubble = bubbleByText(USER_LINE).closest(
      ".chat-bubble-wrap",
    ) as HTMLElement;

    await user.click(within(userBubble).getByTestId("lookup-word-apex"));

    expect(await screen.findByText("エーペックス（ゲーム名）")).toBeTruthy();
    const prompt = requestLlmChatMock.mock.calls[0][0].messages[0]
      .content as string;
    expect(prompt).toContain("apex");
    expect(prompt).toContain(USER_LINE);
  });
});

describe("ConversationScreen (issue #301 抽出パネルの可視性)", () => {
  const convo: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "They use a lot of slang in voice chat.",
        createdAt: "2026-10-13T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Yeah, gamers love slang.",
        createdAt: "2026-10-13T12:00:01.000Z",
      },
      {
        id: "m3",
        role: "user",
        content: "I didn't know that word.",
        createdAt: "2026-10-13T12:00:02.000Z",
      },
    ],
    draft: "",
    topicId: null,
    updatedAt: "2026-10-13T12:00:03.000Z",
  };

  const longExtractJson = (n: number) =>
    JSON.stringify({
      items: Array.from({ length: n }, (_, i) => ({
        type: "vocabulary",
        term: `word${i}`,
        reading: `ワード${i}`,
        meaning: `意味${i}`,
        example: `Example ${i}.`,
        partOfSpeech: "noun",
      })),
    });

  it("抽出パネルが開いたらパネル自身を先頭までスクロールする", async () => {
    // 5件・説明付きで縦に伸びるパネル（スマホ幅で領域に収まらないケース）
    requestLlmChatMock.mockResolvedValue({ content: longExtractJson(5) });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /この会話から学ぶ/ }),
    );

    const panel = await screen.findByTestId("conversation-extract-panel");
    const scrollMock = Element.prototype.scrollIntoView as unknown as {
      mock: { contexts: unknown[]; calls: unknown[][] };
    };
    const startsAtPanel = scrollMock.mock.calls.some(
      (args, i) =>
        scrollMock.mock.contexts[i] === panel &&
        (args[0] as { block?: string } | undefined)?.block === "start",
    );
    expect(startsAtPanel).toBe(true);
  });

  it("抽出エラーカードも見える位置へスクロールする", async () => {
    requestLlmChatMock.mockRejectedValue(new Error("boom"));
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /この会話から学ぶ/ }),
    );

    const card = await screen.findByTestId("conversation-extract-error");
    const scrollMock = Element.prototype.scrollIntoView as unknown as {
      mock: { contexts: unknown[]; calls: unknown[][] };
    };
    const startsAtCard = scrollMock.mock.calls.some(
      (args, i) =>
        scrollMock.mock.contexts[i] === card &&
        (args[0] as { block?: string } | undefined)?.block === "start",
    );
    expect(startsAtCard).toBe(true);
  });
});

/**
 * Issue #324: 文法訂正カードに差分が出ず、同じ英文が3回並ぶだけだった。
 * 訂正文は語単位の差分で出し、空振りの訂正（原文と同一）は既定 OFF + 明示。
 */
describe("ConversationScreen (issue #324 文法訂正カードの差分)", () => {
  const convo: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "we played until midnight and i was so tired next morning",
        createdAt: "2026-10-13T12:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "Sounds like a long night!",
        createdAt: "2026-10-13T12:00:01.000Z",
      },
      {
        id: "m3",
        role: "user",
        content: "Yeah, I was wiped out.",
        createdAt: "2026-10-13T12:00:02.000Z",
      },
    ],
    draft: "",
    topicId: null,
    updatedAt: "2026-10-13T12:00:03.000Z",
  };

  const grammarItems = (correctedVersion: string) =>
    JSON.stringify({
      items: [
        {
          type: "grammar-correction",
          sourceMessageIndex: 0,
          term: "we played until midnight and i was so tired next morning",
          meaning:
            "冠詞が抜けている / 数えられる名詞の単数形には a / an が必要です",
          correctedVersion,
          explanation: "next morning の前に the を置きます。",
        },
      ],
    });

  async function renderAndExtract(content: string) {
    requestLlmChatMock.mockResolvedValue({ content });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();
    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );
    await user.click(
      await screen.findByRole("button", { name: /この会話から学ぶ/ }),
    );
    return { user };
  }

  it("訂正後は語単位の差分で出し、追加語と削除語を強調する", async () => {
    await renderAndExtract(
      grammarItems(
        "We played until midnight and I was so tired the next morning.",
      ),
    );

    const diff = await screen.findByTestId("conversation-extract-diff");
    expect(diff.textContent).toContain("the next morning");
    // 大文字小文字だけの差（i → I）は差分として数えない
    expect(diff.textContent).not.toContain("✓");
    // 見出し語と元の発言が同一なので引用は1回に畳む
    expect(screen.queryByText("元の発言")).toBeNull();
    // 差分が実質あるので既定でチェックが入る
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it("原文と同一の訂正（空振り）は既定 OFF でメッセージを出す", async () => {
    await renderAndExtract(
      grammarItems("we played until midnight and i was so tired next morning"),
    );

    const futile = await screen.findByTestId("conversation-extract-futile");
    expect(futile.textContent).toContain("訂正内容を取得できませんでした");
    expect(screen.queryByTestId("conversation-extract-diff")).toBeNull();
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
  });
});

describe("ConversationScreen (issue #343 日本語のまま送信)", () => {
  const convo: ConversationRecord = {
    id: CONVERSATION_RECORD_ID,
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "Nice! What part are you at right now?",
        createdAt: "2026-12-03T12:00:00.000Z",
      },
    ],
    draft: "",
    updatedAt: "2026-12-03T12:00:01.000Z",
  };

  it("日本語を含む入力は送らず、英語の候補と「このまま送る」を出し、選んだら送る", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "Sure, take your time!" });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const textbox = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    await waitFor(() => expect(textbox).not.toBeDisabled());
    await user.type(textbox, "ちょっと待って、今の返し方わからない");
    await user.click(screen.getByRole("button", { name: "送信" }));

    const warning = await screen.findByTestId("japanese-warning");
    expect(warning.textContent).toContain("日本語が入っています");
    // 送信前に止まるので、日本語が相手に渡らない
    expect(requestLlmChatMock).not.toHaveBeenCalled();

    // 英語の候補は入力欄に入るだけで、勝手に送らない。
    // Issue #379: 「こう言えます」だと自分の文の英訳に見えるため、
    // 定型文であることが分かる見出しに変えた。
    const chip = screen.getByRole("button", {
      name: /うまく言えないときの定型文/,
    });
    expect(chip.textContent).not.toContain("こう言えます");
    await user.click(chip);
    expect(textbox.value).toContain("I'm not sure how to answer that.");
    expect(requestLlmChatMock).not.toHaveBeenCalled();

    // 「このまま送る」を選んだときだけ送られる
    await user.type(textbox, "ちょっと待って");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await user.click(
      await screen.findByRole("button", { name: "このまま送る" }),
    );
    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalled());
  });

  it("英語だけの入力は今までどおり即送信する", async () => {
    requestLlmChatMock.mockResolvedValue({ content: "Got it!" });
    const { storage } = makeStorage(convo, true);
    const user = userEvent.setup();

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const textbox = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    await waitFor(() => expect(textbox).not.toBeDisabled());
    await user.type(textbox, "I am at the final boss.");
    await user.click(screen.getByRole("button", { name: "送信" }));

    expect(screen.queryByTestId("japanese-warning")).toBeNull();
    await waitFor(() => expect(requestLlmChatMock).toHaveBeenCalled());
  });
});

// Issue #374: 設定読み込み中に有効時のプレースホルダを出していたため、
// 「押しても何も起きない入力欄」に見えていた。読み込み中は理由を出す。
describe("ConversationScreen (issue #374 設定読み込み中)", () => {
  it("設定が返るまでは読み込み中のプレースホルダで readOnly、返ると解除する", async () => {
    const { storage, settings } = makeStorage(undefined, true);
    let resolveSettings: (s: Settings) => void = () => {};
    vi.mocked(storage.loadSettings).mockReturnValue(
      new Promise<Settings>((resolve) => {
        resolveSettings = resolve;
      }),
    );

    render(
      <ConversationScreen
        state={makeState()}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const box = screen.getByPlaceholderText(
      "設定を確認しています…",
    ) as HTMLTextAreaElement;
    expect(box.readOnly).toBe(true);
    expect(box.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      resolveSettings(settings);
    });

    await waitFor(() => {
      const ready = screen.getByPlaceholderText(
        "英語でメッセージを入力...",
      ) as HTMLTextAreaElement;
      expect(ready.readOnly).toBe(false);
    });
  });
});
