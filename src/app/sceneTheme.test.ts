import { describe, expect, it } from "vitest";
import {
  SCENES,
  isSceneId,
  paletteForHour,
  pickScene,
  SCENE_LABELS,
} from "./sceneTheme";

describe("sceneTheme", () => {
  it("has a label for every scene", () => {
    for (const s of SCENES) expect(SCENE_LABELS[s].length).toBeGreaterThan(0);
  });

  it("honours ?scene= and falls back to a valid scene", () => {
    expect(pickScene("?scene=water")).toBe("water");
    expect(pickScene("?scene=desert")).toBe("desert");
    // 未知の値・パラメータ無しはランダムだが必ず有効なID
    expect(SCENES).toContain(pickScene("?scene=nope"));
    expect(SCENES).toContain(pickScene(""));
    expect(SCENES).toContain(pickScene());
  });

  it("validates scene ids", () => {
    expect(isSceneId("snow")).toBe(true);
    expect(isSceneId("Snow")).toBe(false);
    expect(isSceneId(null)).toBe(false);
  });

  it("is dark and starry at midnight", () => {
    const p = paletteForHour(0);
    expect(p.starVis).toBeCloseTo(1, 5);
    // 空の上端はほぼ黒
    expect(p.top[0] + p.top[1] + p.top[2]).toBeLessThan(0.15);
  });

  it("hides the stars at midday", () => {
    const p = paletteForHour(12);
    expect(p.starVis).toBeLessThan(0.05);
    // 地平線側は夜より明るい
    expect(p.bottom[2]).toBeGreaterThan(paletteForHour(0).bottom[2]);
  });

  it("moves the celestial body between night and dawn", () => {
    expect(paletteForHour(0).body[1]).toBeGreaterThan(0.7);
    expect(paletteForHour(6).body[1]).toBeLessThan(0.5);
  });

  it("interpolates continuously across the whole day", () => {
    for (let h = 0; h < 24; h += 0.5) {
      const a = paletteForHour(h);
      const b = paletteForHour(h + 0.01);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(a.top[i] - b.top[i])).toBeLessThan(0.05);
        expect(Math.abs(a.bottom[i] - b.bottom[i])).toBeLessThan(0.05);
      }
    }
  });

  it("wraps around midnight", () => {
    const a = paletteForHour(0);
    const b = paletteForHour(24);
    expect(a.top).toEqual(b.top);
    expect(a.starVis).toBeCloseTo(b.starVis, 5);
  });
});
