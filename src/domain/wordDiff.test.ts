import { describe, expect, it } from "vitest";
import { diffWords, hasWordChange } from "./wordDiff";

const render = (before: string, after: string) =>
  diffWords(before, after)
    .map((s) => `${s.kind}:${s.text}`)
    .join(" | ");

describe("diffWords (issue #324)", () => {
  it("追加された語だけを add として出す", () => {
    expect(
      render(
        "we played until midnight and i was so tired next morning",
        "we played until midnight and I was so tired the next morning",
      ),
    ).toBe(
      "same:we played until midnight and I was so tired | add:the | same:next morning",
    );
    expect(
      diffWords(
        "we played until midnight and i was so tired next morning",
        "we played until midnight and I was so tired the next morning",
      ).filter((s) => s.kind === "add"),
    ).toEqual([{ kind: "add", text: "the" }]);
  });

  it("削除された語は remove として出し、表示は元の文の語を保つ", () => {
    const segs = diffWords("I look after the servers", "I look after servers");
    expect(segs).toEqual([
      { kind: "same", text: "I look after" },
      { kind: "remove", text: "the" },
      { kind: "same", text: "servers" },
    ]);
  });

  it("同一文（大文字小文字・句読点だけの差）は差分ゼロ", () => {
    expect(
      diffWords(
        "we played until midnight and i was so tired next morning",
        "We played until midnight and I was so tired next morning.",
      ).every((s) => s.kind === "same"),
    ).toBe(true);
    expect(hasWordChange("I went home.", "i went home")).toBe(false);
  });
});
