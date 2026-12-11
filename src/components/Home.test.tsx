import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AppState } from "../app/types";
import type {
  ConversationSessionMeta,
  StorageProvider,
} from "../storage/types";
import Home from "./Home";

function localToday(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

function makeStorage(sessions: ConversationSessionMeta[]): StorageProvider {
  return {
    loadSettings: vi.fn(async () => ({
      dailyGoalWords: 25,
      selfImproveEnabled: false,
    })),
    loadDueReviews: vi.fn(async () => []),
    countAnswersSince: vi.fn(async () => 0),
    listSessions: vi.fn(async () => []),
    listAnswersSince: vi.fn(async () => []),
    listConversationSessions: vi.fn(async () => sessions),
    listProposals: vi.fn(async () => []),
  } as unknown as StorageProvider;
}

function makeState(): AppState {
  return { decks: [], screen: { name: "home" } } as unknown as AppState;
}

// Issue #341: 会話だけした日に 0% と「連続学習日 1 日」が説明なく並んでいた。
describe("Home (issue #341 会話だけの日の数字)", () => {
  const today = localToday();
  const convo: ConversationSessionMeta = {
    id: "convo-1",
    createdAt: `${today}T12:00:00.000Z`,
    updatedAt: `${today}T12:05:00.000Z`,
    turns: 3,
    preview: "ちょっと待って",
    topicId: "game",
  };

  it("回答0%と連続1日が並ぶ理由を同じカードに書く", async () => {
    render(
      <Home
        state={makeState()}
        dispatch={vi.fn()}
        storage={makeStorage([convo])}
      />,
    );

    const note = await screen.findByTestId("home-conversation-note");
    expect(note.textContent).toContain("会話 3 往復は回答に数えません");
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getByText("1 日")).toBeTruthy();
  });
});

// Issue #374: ホームも読み込み前の 0 が「今日 0 回答」に見えていた。
describe("Home (issue #374 読み込み中の表示)", () => {
  it("設定と集計が返るまでは 0 ではなく「—」を出す", () => {
    const storage = makeStorage([]);
    vi.mocked(storage.loadSettings).mockReturnValue(
      new Promise<never>(() => {}),
    );
    render(<Home state={makeState()} dispatch={vi.fn()} storage={storage} />);

    expect(screen.queryByText(/今日 \d+ \/ 目標/)).toBeNull();
    expect(screen.queryByText("0 日")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });
});
