import { describe, expect, it, vi } from "vitest";
import {
  LLM_REQUIRED_TOOLTIP,
  LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT,
  friendlyLlmError,
  isTransportFailure,
  llmReadiness,
  providersFromSettings,
  requestLlmChat,
  splitSendError,
  testLlmConnection,
  type LlmProviderConfig,
} from "./llm";

function jsonRpc(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function sseResponse(deltas: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const d of deltas) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`,
          ),
        );
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

const primary: LlmProviderConfig = {
  id: "primary",
  label: "プライマリ",
  apiEndpoint: "http://local.test/v1",
  model: "m1",
  apiKey: "",
};

const fallback: LlmProviderConfig = {
  id: "fallback",
  label: "フォールバック",
  apiEndpoint: "http://remote.test/v1",
  model: "m2",
  apiKey: "k",
};

describe("providersFromSettings", () => {
  it("フォールバック未設定ならプライマリ1件", () => {
    const chain = providersFromSettings({
      llmApiEndpoint: "http://a/v1",
      llmModel: "m",
      llmApiKey: "",
      llmFallbackApiEndpoint: "",
    });
    expect(chain).toHaveLength(1);
    expect(chain[0].apiEndpoint).toBe("http://a/v1");
  });

  it("フォールバック設定なら2件・優先度順", () => {
    const chain = providersFromSettings({
      llmApiEndpoint: "http://a/v1",
      llmModel: "m",
      llmApiKey: "",
      llmFallbackApiEndpoint: "http://b/v1",
      llmFallbackModel: "fb",
      llmFallbackApiKey: "key",
    });
    expect(chain.map((p) => p.id)).toEqual(["primary", "fallback"]);
    expect(chain[1].model).toBe("fb");
  });

  it("空エンドポイントなら0件", () => {
    expect(
      providersFromSettings({
        llmApiEndpoint: "  ",
        llmModel: "m",
        llmApiKey: "",
      }),
    ).toHaveLength(0);
  });
});

describe("llmReadiness (issue #209)", () => {
  const EMPTY = "";
  const base = {
    llmApiEndpoint: "https://api.example.com/v1",
    llmModel: "m",
    llmApiKey: EMPTY,
    llmFallbackApiEndpoint: "",
  };

  it("接続テスト成功済みのエンドポイントなら ready", () => {
    const r = llmReadiness({
      ...base,
      llmVerifiedEndpoint: "https://api.example.com/v1",
    });
    expect(r.ready).toBe(true);
    expect(r.message).toBeNull();
  });

  it("エンドポイントが空なら未設定メッセージを返す", () => {
    const r = llmReadiness({ ...base, llmApiEndpoint: "  " });
    expect(r.ready).toBe(false);
    expect(r.message).toContain("未設定");
  });

  it("初期値（localhost:11434）のままならプレースホルダ扱いで ready にしない", () => {
    const r = llmReadiness({
      ...base,
      llmApiEndpoint: LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT,
    });
    expect(r.ready).toBe(false);
    expect(r.message).toContain("初期値");
  });

  it("接続確認が済んでいないエンドポイントは未検証として ready にしない", () => {
    const r = llmReadiness({ ...base, llmVerifiedEndpoint: "" });
    expect(r.ready).toBe(false);
    expect(r.message).toContain("接続確認");
  });

  it("初期値でも接続テストに成功したなら ready（ローカルLLMは正当な設定）", () => {
    const r = llmReadiness({
      ...base,
      llmApiEndpoint: LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT,
      llmVerifiedEndpoint: LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT,
    });
    expect(r.ready).toBe(true);
  });

  it("ツールチップ文言は「設定が必要」を含む", () => {
    expect(LLM_REQUIRED_TOOLTIP).toContain("設定が必要");
  });
});

describe("requestLlmChat", () => {
  it("非ストリーミングでプライマリ成功", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonRpc("hello"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await requestLlmChat({
      providers: [primary],
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("hello");
    expect(result.providerId).toBe("primary");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("プライマリ失敗時はフォールバックが呼ばれる", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(jsonRpc("from fallback"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await requestLlmChat({
      providers: [primary, fallback],
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("from fallback");
    expect(result.providerId).toBe("fallback");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("全失敗時はまとめてエラー、AbortErrorではない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("net down")));
    await expect(
      requestLlmChat({
        providers: [primary, fallback],
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/LLM応答がありません/);
    vi.unstubAllGlobals();
  });

  it("ストリーミング成功: onChunk が呼ばれ全文が返る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(sseResponse(["Ab", "cd"])),
    );
    const chunks: string[] = [];
    const result = await requestLlmChat({
      providers: [primary],
      messages: [{ role: "user", content: "hi" }],
      onChunk: (c) => chunks.push(c),
    });
    expect(result.content).toBe("Abcd");
    expect(chunks).toEqual(["Ab", "cd"]);
    vi.unstubAllGlobals();
  });

  it("ストリーミング非対応APIは非ストリーミングにフォールバック", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 })) // stream: body null
      .mockResolvedValueOnce(jsonRpc("non-stream ok"));
    vi.stubGlobal("fetch", fetchMock);
    const chunks: string[] = [];
    const result = await requestLlmChat({
      providers: [primary],
      messages: [{ role: "user", content: "hi" }],
      onChunk: (c) => chunks.push(c),
    });
    expect(result.content).toBe("non-stream ok");
    expect(chunks).toEqual(["non-stream ok"]);
    vi.unstubAllGlobals();
  });

  it("ユーザーAbortはプロバイダ遷移せず即伝播", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url, init) => {
        const signal: AbortSignal = init.signal;
        return new Promise((_res, rej) => {
          const err = new Error("aborted");
          err.name = "AbortError";
          signal.addEventListener("abort", () => rej(err));
        });
      }),
    );
    const controller = new AbortController();
    const promise = requestLlmChat({
      providers: [primary, fallback],
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
    });
    controller.abort();
    await expect(promise).rejects.toThrow(/Aborted by user/);
    vi.unstubAllGlobals();
  });
});

describe("testLlmConnection", () => {
  it("成功時に ok=true とレイテンシ", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonRpc("pong")));
    const result = await testLlmConnection(primary);
    expect(result.ok).toBe(true);
    expect(typeof result.latencyMs).toBe("number");
    vi.unstubAllGlobals();
  });

  it("失敗時に ok=false とエラー理由", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error("refused"), { name: "TypeError" }),
        ),
    );
    const result = await testLlmConnection(primary);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("refused");
    vi.unstubAllGlobals();
  });
});

describe("friendlyLlmError (issue #111)", () => {
  it("Failed to fetch は行動に紐づく文言へマッピング", () => {
    const out = friendlyLlmError("Failed to fetch");
    expect(out).not.toContain("Failed to fetch");
    expect(out).toContain("CORS");
    expect(out).toContain("URL");
  });

  it("timeout はタイムアウト案内へ", () => {
    expect(friendlyLlmError("timeout")).toContain("タイムアウト");
  });

  it("HTTPステータス別メッセージ", () => {
    expect(friendlyLlmError("LLM API error (401): x")).toContain("APIキー");
    expect(friendlyLlmError("LLM API error (404): x")).toContain("/v1");
    expect(friendlyLlmError("LLM API error (429): x")).toContain("レート制限");
    expect(friendlyLlmError("LLM API error (503): x")).toContain(
      "LLMサーバー側",
    );
  });

  it("未知のエラーはそのまま返す", () => {
    expect(friendlyLlmError("some odd failure")).toBe("some odd failure");
  });

  it("Failed to fetch 文言はエンジニア向け生文字列を避ける（issue #122）", () => {
    const out = friendlyLlmError("Failed to fetch");
    expect(out).not.toContain("most likely");
    expect(out).not.toMatch(/[A-Za-z]+ or [A-Za-z]+/);
  });
});

describe("isTransportFailure (issue #123)", () => {
  it("到達不能・タイムアウト・CORSは輸送系失敗", () => {
    expect(isTransportFailure("Failed to fetch")).toBe(true);
    expect(isTransportFailure("timeout of 15000ms exceeded")).toBe(true);
    expect(isTransportFailure("CORS拒否: ...")).toBe(true);
    expect(isTransportFailure("エンドポイントに到達できません")).toBe(true);
  });
  it("認証・レート制限は輸送系失敗ではない（検証マーカーは残る）", () => {
    expect(isTransportFailure("LLM API error (401): bad key")).toBe(false);
    expect(isTransportFailure("LLM API error (429): slow down")).toBe(false);
  });
});

describe("splitSendError (issue #122)", () => {
  it(" combines文字列をユーザー向け要約と技術詳細に分離する", () => {
    const raw =
      "LLM応答がありません（1件のプロバイダに失敗）。設定を確認してください。\nprimary: ブラウザからエンドポイントに届きません。";
    const { summary, details } = splitSendError(raw);
    expect(summary).toContain("送信できませんでした");
    expect(summary).toContain("1");
    expect(summary).not.toContain("LLM応答がありません");
    expect(details).toContain("primary:");
  });
  it("想定外の文字列は汎用要約＋全文を詳細に回す", () => {
    const { summary, details } = splitSendError("weird crash");
    expect(summary).toContain("送信できませんでした");
    expect(details).toBe("weird crash");
  });
  // Issue #353: timeout was summarized as "設定画面でエンドポイントを確認" —
  // the server is just not answering, so pointing at Settings cannot fix it.
  it("タイムアウトは設定画面へ送らず、サーバー無応答として要約する（#353）", () => {
    const raw =
      "LLM応答がありません（1件のプロバイダに失敗）。設定を確認してください。\nプライマリ: タイムアウト（応答がありません）。サーバーが高負荷かモデルのロード中です";
    const { summary, details } = splitSendError(raw);
    expect(summary).toContain("応答しませんでした");
    expect(summary).toContain("設定は変えずに");
    expect(summary).not.toContain("設定画面");
    expect(details).toContain("タイムアウト");
  });
});
