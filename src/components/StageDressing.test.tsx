import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import StageDressing from "./StageDressing";

describe("StageDressing ambient layers (#93)", () => {
  it("renders the traveler, star fields, mist, and firefly motes as decorative layers", () => {
    const { container } = render(<StageDressing />);
    // every ambient node must be aria-hidden (pure decoration)
    const fixed = [...container.querySelectorAll("div")];
    expect(fixed.length).toBeGreaterThanOrEqual(5);
    for (const el of fixed) {
      expect(el.getAttribute("aria-hidden")).toBe("true");
    }
    const motes = container.querySelectorAll("span");
    expect(motes.length).toBe(7);
  });

  it("drives each mote with CSS custom properties for position and timing", () => {
    const { container } = render(<StageDressing />);
    const motes = [...container.querySelectorAll("span")];
    for (const m of motes) {
      const css = m.getAttribute("style") ?? "";
      expect(css).toContain("--x");
      expect(css).toContain("--y");
      expect(css).toContain("--dur");
      expect(css).toContain("--delay");
    }
    // deterministic layout: no two motes share the same spot
    const xs = motes.map((m) => m.getAttribute("style"));
    expect(new Set(xs).size).toBe(xs.length);
  });

  it("adds the #97 sky veil as a decorative layer", () => {
    const { container } = render(<StageDressing />);
    const veil = container.querySelector("[aria-hidden='true']");
    const veils = [...container.querySelectorAll("div")].filter((d) =>
      (d.className as string).includes("skyVeil"),
    );
    expect(veils).toHaveLength(1);
    expect(veils[0].getAttribute("aria-hidden")).toBe("true");
    expect(veil).not.toBeNull();
  });

  it("keeps a walking character in the scene (Kenney walk sheet)", () => {
    const { container } = render(<StageDressing />);
    // 旧 traveler-sheet.png は Kenney の歩行スプライトに置き換えた
    const walker = container.querySelector("[data-sprite^='wanderer']");
    expect(walker).not.toBeNull();
  });

  // WebGL版は星空・霧・稜線・地面を自分で描く。CSS側も出すと地面が二重になる。
  it("hands the sky, mist and mountains over to WebGL when hd2d is on", () => {
    const { container } = render(<StageDressing hd2d />);
    const classes = [...container.querySelectorAll("div")].map(
      (d) => d.className as string,
    );
    expect(classes.some((c) => c.includes("mountains"))).toBe(false);
    expect(classes.some((c) => c.includes("starsFar"))).toBe(false);
    expect(classes.some((c) => c.includes("starsNear"))).toBe(false);
    expect(classes.some((c) => c.includes("mist"))).toBe(false);
    // 空気感を出す蛍と、時間帯のベールは残す
    expect(container.querySelectorAll("span")).toHaveLength(7);
    expect(
      classes.some((c) => c.includes("skyVeil")),
    ).toBe(true);
    // 小物とキャラクターは WebGL でも出す
    expect(container.querySelector("[data-sprite^='wanderer']")).not.toBeNull();
  });
});
