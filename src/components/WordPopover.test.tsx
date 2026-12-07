import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import WordPopover from "./WordPopover";
import type { WordMeaning } from "../domain/wordLookup";

const meaning = (term: string): WordMeaning => ({
  term,
  reading: "",
  partOfSpeech: "noun",
  meaning: "意味",
  example: "",
  exampleJa: "",
});

const renderPopover = (term: string, resolved: WordMeaning | null) =>
  render(
    <WordPopover
      term={term}
      status={resolved ? "ready" : "loading"}
      meaning={resolved}
      error={null}
      canSpeak={false}
      addState="idle"
      onSpeak={vi.fn()}
      onAdd={vi.fn()}
      onClose={vi.fn()}
    />,
  );

describe("WordPopover (#290)", () => {
  it("見出し語がタップ語と違うときはタップ語を併記する", () => {
    renderPopover("same", meaning("seem"));
    expect(screen.getByTestId("word-popover-tapped")).toHaveTextContent(
      "タップした語: same",
    );
  });

  it("見出し語がタップ語と同じ（大小文字差のみ）なら併記しない", () => {
    renderPopover("Same", meaning("same"));
    expect(screen.queryByTestId("word-popover-tapped")).toBeNull();
  });

  it("意味が未取得のあいだは併記しない", () => {
    renderPopover("same", null);
    expect(screen.queryByTestId("word-popover-tapped")).toBeNull();
  });
});

describe("WordPopover (#323)", () => {
  it("発音記号のスラッシュが二重でも1組で描画する", () => {
    renderPopover("sample", { ...meaning("sample"), reading: "//ˈsæmpl//" });
    expect(screen.getByText("/ˈsæmpl/")).toBeInTheDocument();
  });

  it("発音記号が空なら括弧を描画しない", () => {
    renderPopover("sample", { ...meaning("sample"), reading: "//" });
    expect(screen.queryByText("//")).toBeNull();
  });

  it("固有名詞の見出し語はタップした表記（大文字を保つ）で出す", () => {
    renderPopover("Elden", meaning("elden"));
    expect(screen.getByTestId("word-popover")).toHaveTextContent("Elden");
  });
});

describe("WordPopover (#344)", () => {
  it("追加直後はデッキ名と「デッキを見る」を出す", () => {
    const onOpenDeck = vi.fn();
    render(
      <WordPopover
        term="punctual"
        status="ready"
        meaning={meaning("punctual")}
        error={null}
        canSpeak={false}
        addState="saved"
        addDeckTitle="会話から抽出"
        onSpeak={vi.fn()}
        onAdd={vi.fn()}
        onOpenDeck={onOpenDeck}
        onClose={vi.fn()}
      />,
    );
    const note = screen.getByTestId("word-popover-added-note");
    expect(note).toHaveTextContent("会話から抽出");
    screen.getByRole("button", { name: "デッキを見る" }).click();
    expect(onOpenDeck).toHaveBeenCalledTimes(1);
  });

  it("デッキ名が無ければ追加先の注記を出さない", () => {
    render(
      <WordPopover
        term="punctual"
        status="ready"
        meaning={meaning("punctual")}
        error={null}
        canSpeak={false}
        addState="idle"
        onSpeak={vi.fn()}
        onAdd={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("word-popover-added-note")).toBeNull();
  });
});
