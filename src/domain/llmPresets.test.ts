import { describe, expect, it } from "vitest";
import {
  LLM_PRESETS,
  LLM_PRESETS_SOURCE,
  presetById,
  presetFields,
} from "./llmPresets";

describe("llmPresets", () => {
  it("has unique ids and at least one keyless preset", () => {
    const ids = LLM_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LLM_PRESETS.some((p) => !p.needsKey)).toBe(true);
  });

  it("every preset is an https OpenAI-compatible base URL", () => {
    for (const p of LLM_PRESETS) {
      expect(p.endpoint.startsWith("https://")).toBe(true);
      // ベースURL。末尾スラッシュは付けない（chatUrl が /chat/completions を足す）
      expect(p.endpoint.endsWith("/")).toBe(false);
      expect(p.endpoint.endsWith("/chat/completions")).toBe(false);
      expect(p.model.length).toBeGreaterThan(0);
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.note.length).toBeGreaterThan(0);
    }
  });

  it("the recommended (first) preset needs no key", () => {
    expect(LLM_PRESETS[0].needsKey).toBe(false);
    expect(LLM_PRESETS[0].id).toBe("kilo");
  });

  it("returns undefined for unknown ids", () => {
    expect(presetById("nope")).toBeUndefined();
    expect(presetById("kilo")?.endpoint).toBe(
      "https://ai-gateway.kilo.ai/api/v1",
    );
  });

  it("maps a preset to settings fields with an empty key", () => {
    const p = presetById("kilo")!;
    expect(presetFields(p)).toEqual({
      llmApiEndpoint: p.endpoint,
      llmModel: p.model,
      llmApiKey: "",
    });
  });

  it("records where the list came from", () => {
    expect(LLM_PRESETS_SOURCE).toContain("awesome-free-ai-apis");
  });
});
