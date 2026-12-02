import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AppState } from "../app/types";
import type { Deck } from "../content/schema";
import { loadBundledDecks } from "../content/loader";
import { CONVERSATION_DECK_ID } from "../domain/conversationExtract";
import { MANUAL_DECK_ID, buildManualDeck } from "../domain/manualDeck";
import type { StorageProvider } from "../storage/types";
import { DEFAULT_SETTINGS } from "../storage/types";
import DeckList from "./DeckList";

// ---------------------------------------------------------------------------
// Issue #42: deck rows are .menu-item buttons with a ▸ caret that follows
// hover / keyboard focus (pseudo-element, checked via class + focus state).
// ---------------------------------------------------------------------------

function makeState(decks: Deck[]): AppState {
  return { screen: { name: "deckList" }, decks, selectedDeckId: null };
}

async function firstDeck(): Promise<Deck> {
  const { decks } = await loadBundledDecks();
  return decks[0].deck;
}

/** Escape a literal string for use inside a RegExp. */
function reLiteral(s: string): RegExp {
  return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

describe("DeckList menu-item rows (issue #42)", () => {
  it("renders each deck as a menu-item button (no separate 開く button)", async () => {
    const deck = await firstDeck();
    render(<DeckList state={makeState([deck])} dispatch={vi.fn()} />);

    const row = screen.getByRole("button", { name: reLiteral(deck.title) });
    expect(row.className).toContain("menu-item");
    expect(screen.queryByRole("button", { name: "開く" })).toBeNull();
  });

  it("clicking a deck row dispatches go → deckHome with the deck id", async () => {
    const deck = await firstDeck();
    const dispatch = vi.fn();
    render(<DeckList state={makeState([deck])} dispatch={dispatch} />);

    await userEvent.click(
      screen.getByRole("button", { name: reLiteral(deck.title) }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "go",
      screen: { name: "deckHome", deckId: deck.deckId },
    });
  });

  it("keyboard focus lands on the deck row so the caret can follow", async () => {
    const deck = await firstDeck();
    const user = userEvent.setup();
    render(<DeckList state={makeState([deck])} dispatch={vi.fn()} />);

    const row = screen.getByRole("button", { name: reLiteral(deck.title) });
    await user.tab(); // 単語を追加 button
    await user.tab(); // 戻る button
    await user.tab(); // deck row
    expect(document.activeElement).toBe(row);
  });
});

describe("DeckList の並び（issue #151）", () => {
  it("会話から抽出したデッキはサンプルより上に出す", async () => {
    const { decks } = await loadBundledDecks();
    const sample: Deck = decks[0].deck;
    const mine: Deck = {
      ...sample,
      deckId: CONVERSATION_DECK_ID,
      source: "conversation",
      level: "beginner",
      title: "会話から抽出 (2026-09-29)",
    };

    // state ではサンプルが先（追加順のまま）でも、表示は自分のデッキが先頭
    render(<DeckList state={makeState([sample, mine])} dispatch={vi.fn()} />);

    // ナビのボタン（単語を追加 / 戻る）を除いたデッキ行だけを見る。
    const deckRows = screen
      .getAllByRole("button")
      .filter((b) => b.className.includes("menu-item"));
    expect(deckRows[0].textContent).toContain("会話から抽出 (2026-09-29)");
    expect(deckRows[1].textContent).toContain(sample.title);
    expect(deckRows[0].textContent).toContain("初級");
    expect(deckRows[0].textContent).not.toContain("beginner");

    // まとまりの見出し（複数たまったときにここへ集まる）
    expect(screen.getByText("自分のデッキ")).toBeTruthy();
    expect(screen.getByText("サンプル")).toBeTruthy();
  });

  it("自分のデッキが無いときは見出しを増やさない", async () => {
    const { decks } = await loadBundledDecks();
    render(<DeckList state={makeState([decks[0].deck])} dispatch={vi.fn()} />);

    expect(screen.queryByText("自分のデッキ")).toBeNull();
    expect(screen.getByText("デッキ")).toBeTruthy();
  });
});

describe("DeckList 単語を追加（issue #178）", () => {
  it("貼り付けた語を検証して保存し、一覧を更新する", async () => {
    const { decks } = await loadBundledDecks();
    const dispatch = vi.fn();
    const saveUserDeck = vi.fn().mockResolvedValue(undefined);
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck])}
        dispatch={dispatch}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.type(
      screen.getByRole("textbox"),
      "commute, 通勤する, I commute by train.",
    );
    await user.click(screen.getByRole("button", { name: "追加する" }));

    expect(saveUserDeck).toHaveBeenCalledTimes(1);
    const saved = saveUserDeck.mock.calls[0][0];
    expect(saved.deckId).toBe(MANUAL_DECK_ID);
    expect(saved.deck.lessons[0].words[0].term).toBe("commute");

    expect(dispatch).toHaveBeenCalledWith({
      type: "setDecks",
      decks: expect.arrayContaining([
        expect.objectContaining({ deckId: MANUAL_DECK_ID }),
      ]),
    });
  });

  it("追加後に「N語追加しました」を出し、重複はスキップしたと伝える", async () => {
    // Issue #275: 黙って閉じるだけだったのを、結果を1行残すようにする。
    const { decks } = await loadBundledDecks();
    const existing = buildManualDeck([{ term: "resilient", meaning: "粘り強い" }], {
      now: "2026-11-15T00:00:00.000Z",
    });
    const saveUserDeck = vi.fn().mockResolvedValue(undefined);
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck, existing])}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.type(
      screen.getByRole("textbox"),
      "resilient, 粘り強い\ncommute, 通勤する",
    );
    await user.click(screen.getByRole("button", { name: "追加する" }));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("1 語を");
    expect(notice.textContent).toContain("1 語は既にあったのでスキップ");
    // 2語目は実際に増えている（黙って捨てていない）。
    const saved = saveUserDeck.mock.calls[0][0];
    expect(saved.deck.lessons[0].words).toHaveLength(2);
  });

  // Issue #332: 2 行貼って 2 行目だけ書式が崩れているとき、1 行目だけ追加しつつ
  // 「2 行目が落ちた理由」をダイアログを閉じた後も残す。
  it("書式が崩れた行を黙って捨てず、行番号と理由を通知に残す", async () => {
    const { decks } = await loadBundledDecks();
    const saveUserDeck = vi.fn().mockResolvedValue(undefined);
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck])}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.type(
      screen.getByRole("textbox"),
      "chill out, 落ち着く\n, 意味だけ",
    );
    await user.click(screen.getByRole("button", { name: "追加する" }));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("1 語を");
    expect(notice.textContent).toContain("2 行のうち 1 行は書式が違う");
    const list = screen.getByTestId("add-skipped-lines");
    expect(list.textContent).toContain("2行目");
    expect(list.textContent).toContain(
      "語を入力してください（意味は後からでも入れられます）",
    );
    const saved = saveUserDeck.mock.calls[0][0];
    expect(saved.deck.lessons[0].words).toHaveLength(1);
  });

  it("「意味を上書き」を選ぶと重複語の意味が更新され、それが通知に出る", async () => {
    // Issue #275（残作業）: 重複はスキップ固定だったのを選べるようにする。
    const { decks } = await loadBundledDecks();
    const existing = buildManualDeck([{ term: "resilient", meaning: "粘り強い" }], {
      now: "2026-11-19T00:00:00.000Z",
    });
    const saveUserDeck = vi.fn().mockResolvedValue(undefined);
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck, existing])}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.selectOptions(
      screen.getByLabelText("既にある語"),
      "update",
    );
    await user.type(
      screen.getByRole("textbox"),
      "resilient, しなやかな、回復力のある\ncommute, 通勤する",
    );
    await user.click(screen.getByRole("button", { name: "追加する" }));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("1 語を");
    expect(notice.textContent).toContain("1 語の意味を更新");

    const saved = saveUserDeck.mock.calls[0][0];
    const words = saved.deck.lessons[0].words;
    expect(words).toHaveLength(2);
    expect(
      words.find((w: { term: string }) => w.term === "resilient").meaning,
    ).toBe("しなやかな、回復力のある");
  });

  // Issue #333: 意味が分からない語は語だけで追加できる（「意味未設定」で保存）。
  it("語だけでも追加でき、意味は未設定で保存される", async () => {
    const { decks } = await loadBundledDecks();
    const saveUserDeck = vi.fn().mockResolvedValue(undefined);
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck])}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.type(screen.getByRole("textbox"), "gibberish");
    await user.click(screen.getByRole("button", { name: "追加する" }));

    const saved = saveUserDeck.mock.calls[0][0];
    const words = saved.deck.lessons[0].words;
    expect(words).toHaveLength(1);
    expect(words[0].term).toBe("gibberish");
    expect(words[0].meaning).toBe("意味未設定");
  });

  it("語が空の行はエラーを出し、保存しない", async () => {
    const { decks } = await loadBundledDecks();
    const saveUserDeck = vi.fn();
    const storage = { saveUserDeck } as unknown as StorageProvider;

    render(
      <DeckList
        state={makeState([decks[0].deck])}
        dispatch={vi.fn()}
        storage={storage}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "単語を追加" }));
    await user.type(screen.getByRole("textbox"), ", 意味だけ");
    await user.click(screen.getByRole("button", { name: "追加する" }));

    expect(saveUserDeck).not.toHaveBeenCalled();
    expect(screen.getByText(/1行目/)).toBeTruthy();
  });
});

describe("DeckList デッキの非表示（issue #181）", () => {
  it("非表示にすると一覧から外れ、settings に保存される", async () => {
    const { decks } = await loadBundledDecks();
    const deck = decks[0].deck;
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const storage = {
      loadSettings: vi.fn().mockResolvedValue({
        ...DEFAULT_SETTINGS,
        hiddenDeckIds: [],
      }),
      saveSettings,
    } as unknown as StorageProvider;

    render(
      <DeckList state={makeState([deck])} dispatch={vi.fn()} storage={storage} />,
    );

    const user = userEvent.setup();
    // Issue #218: 「非表示」は状態に見えるので動詞「隠す」＋ aria-label にした。
    await user.click(
      await screen.findByRole("button", { name: "このデッキを一覧から隠す" }),
    );

    expect(saveSettings).toHaveBeenCalledWith({ hiddenDeckIds: [deck.deckId] });
    // 一覧のデッキ行（ボタン）は消え、非表示セクション側に移る
    expect(
      screen.queryByRole("button", { name: reLiteral(deck.title) }),
    ).toBeNull();
    expect(screen.getByText("非表示のデッキ（1）")).toBeTruthy();
  });

  it("保存済みの非表示デッキは最初から一覧に出ない（戻せる）", async () => {
    const { decks } = await loadBundledDecks();
    const deck = decks[0].deck;
    const storage = {
      loadSettings: vi.fn().mockResolvedValue({
        ...DEFAULT_SETTINGS,
        hiddenDeckIds: [deck.deckId],
      }),
      saveSettings: vi.fn(),
    } as unknown as StorageProvider;

    render(
      <DeckList state={makeState([deck])} dispatch={vi.fn()} storage={storage} />,
    );

    await screen.findByText("非表示のデッキ（1）");
    expect(
      screen.queryByRole("button", { name: reLiteral(deck.title) }),
    ).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "表示に戻す" }));
    expect(
      screen.getByRole("button", { name: reLiteral(deck.title) }),
    ).toBeTruthy();
  });
});
