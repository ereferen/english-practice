/**
 * 共通LLM呼び出しレイヤー (issue #18)
 *
 * - マルチプロバイダ対応: providers は優先度順（先頭がプライマリ、以降はフォールバック）
 * - ストリーミング非対応API向けに非ストリーミングへフォールバック
 * - プロバイダごとのタイムアウト（#21: ローカル30s / 外部15s を想定し呼び出し側で指定）
 * - 全プロバイダ失敗時はまとめてエラー化、ユーザー側AbortSignalは即伝播
 */

export interface LlmProviderConfig {
  id: string;
  label: string;
  apiEndpoint: string;
  model: string;
  apiKey: string;
}

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmChatOptions {
  providers: LlmProviderConfig[];
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  onChunk?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface LlmChatResult {
  content: string;
  providerId: string;
  providerLabel: string;
}

export const DEFAULT_LLM_TIMEOUT_MS = 30_000;

/**
 * Settings（単一＋フォールバック）から優先度順のプロバイダチェーンを構築。
 * 既存の単一設定との互換移行パス（issue #18）。
 */
export function providersFromSettings(settings: {
  llmApiEndpoint: string;
  llmModel: string;
  llmApiKey: string;
  llmFallbackApiEndpoint?: string;
  llmFallbackModel?: string;
  llmFallbackApiKey?: string;
}): LlmProviderConfig[] {
  const providers: LlmProviderConfig[] = [];
  if (settings.llmApiEndpoint.trim()) {
    providers.push({
      id: "primary",
      label: "プライマリ",
      apiEndpoint: settings.llmApiEndpoint.trim(),
      model: settings.llmModel.trim(),
      apiKey: settings.llmApiKey,
    });
  }
  if (settings.llmFallbackApiEndpoint?.trim()) {
    providers.push({
      id: "fallback",
      label: "フォールバック",
      apiEndpoint: settings.llmFallbackApiEndpoint.trim(),
      model: settings.llmFallbackModel?.trim() ?? "",
      apiKey: settings.llmFallbackApiKey ?? "",
    });
  }
  return providers;
}

/**
 * 初期値（保存しただけ未設定）のエンドポイント。この値のままなら
 * 「設定したつもり」で LLM 依存ボタンを押せてしまうため、プレースホルダとして扱う。
 */
export const LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT = "http://localhost:11434/v1";

/** 未設定・未検証のボタンに付ける共通ツールチップ（issue #209）。 */
export const LLM_REQUIRED_TOOLTIP =
  "設定が必要（設定画面でLLMの接続テストを成功させてください）";

export interface LlmReadiness {
  /** 英会話・補充問題・弱点分析を実行してよいか。 */
  ready: boolean;
  /** 押せない理由（設定画面のバナーと同じ文言）。ready のとき null。 */
  message: string | null;
}

/**
 * Issue #209: 「LLMが使える状態か」の単一判断源。
 *
 * 以前は英会話だけが未設定を検知してボタンを disabled にし、補充問題・弱点分析は
 * 押させてから失敗画面に飛ばしていた。同じ判定を共有して、押す前に状態が分かる
 * ようにする。判定は会話送信ゲート（#130）と同じ「接続テストが成功した endpoint か」。
 */
export function llmReadiness(
  settings: {
    llmApiEndpoint: string;
    llmModel: string;
    llmApiKey: string;
    llmFallbackApiEndpoint?: string;
    llmFallbackModel?: string;
    llmFallbackApiKey?: string;
    llmVerifiedEndpoint?: string;
  },
): LlmReadiness {
  const chain = providersFromSettings(settings);
  if (chain.length === 0) {
    return {
      ready: false,
      message:
        "⚠ APIエンドポイントが未設定です。設定画面からLLMのエンドポイントを指定してください。",
    };
  }
  if (
    (settings.llmVerifiedEndpoint ?? "").trim() ===
    chain[0].apiEndpoint.trim()
  ) {
    return { ready: true, message: null };
  }
  if (chain[0].apiEndpoint.trim() === LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT) {
    return {
      ready: false,
      message: `⚠ 保存されているエンドポイントが初期値（${LOCAL_OLLAMA_PLACEHOLDER_ENDPOINT}）のままです。このPC上のローカルサーバを指すプレースホルダで、デプロイ先からは使えません。設定画面で実際に接続できるエンドポイント（例: 別PCのOllama や OpenRouter 等）を入力するか、この端末のローカルサーバ相手に「接続テスト（プライマリ）」を成功させてください。`,
    };
  }
  return {
    ready: false,
    message:
      "⚠ このエンドポイントはまだ接続確認が済んでいません。設定画面の「接続テスト（プライマリ）」に成功すると、この警告は消えます。",
  };
}

export class LlmUserAbortError extends Error {
  constructor() {
    super("Aborted by user");
    this.name = "AbortError";
  }
}

/** Streaming was accepted by the API but produced nothing usable. */
class StreamingUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamingUnsupportedError";
  }
}

function chatUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, "")}/chat/completions`;
}

function headersFor(provider: LlmProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (provider.apiKey) {
    headers["Authorization"] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

function payloadFor(
  provider: LlmProviderConfig,
  messages: LlmMessage[],
  opts: Pick<LlmChatOptions, "maxTokens" | "temperature">,
  stream: boolean,
) {
  return {
    model: provider.model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    stream,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? 512,
  };
}

/**
 * Combine a user-provided abort signal with a timeout.
 * Returns a fetch-level signal plus a timer for whether the timeout fired.
 */
function withTimeout(
  userSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timeoutFired = false;
  const timer = setTimeout(() => {
    timeoutFired = true;
    controller.abort();
  }, timeoutMs);
  const onUserAbort = () => controller.abort();
  if (userSignal) {
    if (userSignal.aborted) onUserAbort();
    else userSignal.addEventListener("abort", onUserAbort);
  }
  return {
    signal: controller.signal,
    timedOut: () => timeoutFired,
    cleanup: () => {
      clearTimeout(timer);
      userSignal?.removeEventListener("abort", onUserAbort);
    },
  };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Issue #111: map raw browser/API error strings to action-linked Japanese
 * wording so users see "what to fix" instead of "Failed to fetch".
 */
export function friendlyLlmError(raw: string): string {
  const s = raw.trim();
  if (!s) return "不明なエラー";
  if (s === "Failed to fetch" || s.includes("Failed to fetch")) {
    return "ブラウザからエンドポイントに届きません。URLが正しいか（末尾が /v1 になっているか）、サーバー側でブラウザからの接続（CORS）が許可されているかを確認してください";
  }
  if (s === "timeout" || s.includes("timeout")) {
    return "タイムアウト（応答がありません）。サーバーが高負荷かモデルのロード中です";
  }
  const status = s.match(/LLM API error \((\d+)\)/);
  if (status) {
    const code = Number(status[1]);
    if (code === 401 || code === 403) {
      return `${code} Unauthorized — APIキーの設定を確認してください`;
    }
    if (code === 404) {
      return "404 Not Found — エンドポイントのパスが違います（例: http://host:port/v1 のように /v1 まで必要）";
    }
    if (code === 429) {
      return "429 Too Many Requests — レート制限に達しました。少し待って再試行してください";
    }
    if (code >= 500) {
      return `サーバーエラー（${code}）— LLMサーバー側で問題が発生しています`;
    }
    return `APIエラー（${code}）`;
  }
  if (s.includes("unexpected response format")) {
    return "応答形式が OpenAI 互換ではありません — /v1/chat/completions に対応したサーバーを指定してください";
  }
  return s;
}

// Issue #80: a bare "Failed to fetch" conflates two very different problems:
// the server replied but withheld CORS headers (browser direct-connect is
// impossible → needs a same-origin relay), vs. the host is unreachable at
// all (wrong URL / offline). A mode:"no-cors" probe is opaque but still
// rejects on network failure, so it separates the two cases.
export type EndpointDiagnosis = "cors-blocked" | "unreachable";

export async function diagnoseFetchFailure(
  endpoint: string,
  timeoutMs = 8_000,
): Promise<EndpointDiagnosis> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(endpoint, {
      method: "GET",
      mode: "no-cors",
      signal: controller.signal,
    });
    // Opaque success ⇒ the server answered ⇒ the earlier POST died on CORS.
    return "cors-blocked";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

async function assertOk(response: Response): Promise<void> {
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `LLM API error (${response.status}): ${body.slice(0, 300)}`,
    );
  }
}

/** Non-streaming completion. */
async function completeOnce(
  provider: LlmProviderConfig,
  opts: LlmChatOptions,
): Promise<string> {
  const { signal, timedOut, cleanup } = withTimeout(
    opts.signal,
    opts.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
  );
  try {
    const response = await fetch(chatUrl(provider.apiEndpoint), {
      method: "POST",
      headers: headersFor(provider),
      body: JSON.stringify(payloadFor(provider, opts.messages, opts, false)),
      signal,
    });
    await assertOk(response);
    const data = await response.json();
    const message = data?.choices?.[0]?.message;
    let content = message?.content;
    // 推論モデル（GPT-OSS 等）は content が null で reasoning だけ返すことがある。
    // 形式上は OpenAI 互換なので、その場合は空文字として扱う（例外にしない）。
    const reasoning = message?.reasoning_content ?? message?.reasoning;
    if (content == null && typeof reasoning === "string") content = "";
    if (typeof content !== "string") {
      throw new Error("LLM API returned unexpected response format");
    }
    return content;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      if (timedOut()) throw new Error("timeout");
      throw new LlmUserAbortError();
    }
    throw e;
  } finally {
    cleanup();
  }
}

/** SSE streaming completion. Calls onChunk per delta. */
async function streamOnce(
  provider: LlmProviderConfig,
  opts: LlmChatOptions,
): Promise<string> {
  const { signal, timedOut, cleanup } = withTimeout(
    opts.signal,
    opts.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
  );
  try {
    const response = await fetch(chatUrl(provider.apiEndpoint), {
      method: "POST",
      headers: headersFor(provider),
      body: JSON.stringify(payloadFor(provider, opts.messages, opts, true)),
      signal,
    });
    await assertOk(response);

    const reader = response.body?.getReader();
    if (!reader) {
      throw new StreamingUnsupportedError("response body is not readable");
    }

    const decoder = new TextDecoder();
    let fullContent = "";
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "data: [DONE]") continue;
        if (!trimmed.startsWith("data: ")) continue;
        try {
          const json = JSON.parse(trimmed.slice(6));
          const delta = json?.choices?.[0]?.delta?.content ?? "";
          if (delta) {
            fullContent += delta;
            opts.onChunk?.(delta);
          }
        } catch {
          // skip malformed SSE lines
        }
      }
    }

    if (!fullContent) {
      throw new StreamingUnsupportedError("stream produced no content");
    }
    return fullContent;
  } catch (e) {
    if (e instanceof StreamingUnsupportedError) throw e;
    if (e instanceof Error && e.name === "AbortError") {
      if (timedOut()) throw new Error("timeout");
      throw new LlmUserAbortError();
    }
    throw e;
  } finally {
    cleanup();
  }
}

/**
 * Try providers in order. Within one provider: if onChunk is given, attempt
 * streaming first and fall back to a single non-streaming chunk when the API
 * does not support streaming. Errors (except user abort) move to the next
 * provider.
 */
export async function requestLlmChat(
  opts: LlmChatOptions,
): Promise<LlmChatResult> {
  const failures: string[] = [];

  for (const provider of opts.providers) {
    if (opts.signal?.aborted) throw new LlmUserAbortError();
    try {
      if (opts.onChunk) {
        try {
          const content = await streamOnce(provider, opts);
          return {
            content,
            providerId: provider.id,
            providerLabel: provider.label,
          };
        } catch (e) {
          if (e instanceof LlmUserAbortError) throw e;
          if (
            e instanceof StreamingUnsupportedError ||
            (e instanceof Error &&
              e.message.includes("unexpected response format"))
          ) {
            // Streaming not usable on this provider: non-streaming fallback.
            const content = await completeOnce(provider, opts);
            opts.onChunk(content);
            return {
              content,
              providerId: provider.id,
              providerLabel: provider.label,
            };
          }
          throw e;
        }
      }
      const content = await completeOnce(provider, opts);
      return {
        content,
        providerId: provider.id,
        providerLabel: provider.label,
      };
    } catch (e) {
      if (e instanceof LlmUserAbortError) throw e;
      // Issue #111: the combined error text lands verbatim in the chat error
      // card, so map it here once for every caller.
      failures.push(`${provider.label}: ${friendlyLlmError(errorMessage(e))}`);
    }
  }

  throw new Error(
    `LLM応答がありません（${failures.length}件のプロバイダに失敗）。設定を確認してください。` +
      (failures.length ? `\n${failures.join("\n")}` : ""),
  );
}

export interface LlmConnectionTestResult {
  ok: boolean;
  error?: string;
  latencyMs: number;
}

/**
 * Issue #123: transport-level failures (server unreachable / CORS / timeout)
 * mean the endpoint itself can no longer be trusted → the saved
 * "verified endpoint" marker should be cleared so the conversation tab
 * re-warns. Auth/rate-limit/API errors keep the marker (the pipe works,
 * the credentials don't).
 */
export function isTransportFailure(errText: string): boolean {
  const s = errText.toLowerCase();
  return (
    s.includes("failed to fetch") ||
    s.includes("timeout") ||
    s.includes("cors") ||
    s.includes("到達できません") ||
    s.includes("リレー")
  );
}

/**
 * Issue #122: the combined send-failure string was engineer-facing raw
 * text dumped into the chat. Split it into a short user-facing summary
 * and a details block (rendered behind 詳しく).
 */
export function splitSendError(raw: string): {
  summary: string;
  details: string;
} {
  const marker = "設定を確認してください。";
  const idx = raw.indexOf(marker);
  const n = raw.match(/（(\d+)件/);
  const count = n ? n[1] : "1";
  const details = idx === -1 ? raw : raw.slice(idx + marker.length).trim();
  // Issue #353: a timeout means "the server did not answer" — telling the user
  // to open Settings and change the endpoint sends them somewhere that cannot
  // fix it. Only reachability/settings failures keep the 設定画面 wording.
  if (raw.includes("タイムアウト")) {
    return {
      summary: `送信できませんでした（接続先 ${count} 件が応答しませんでした）。設定は変えずに、少し待って再送してください。`,
      details,
    };
  }
  if (idx === -1) {
    return {
      summary: "送信できませんでした。少し待ってからもう一度お試しください。",
      details: raw,
    };
  }
  return {
    summary: `送信できませんでした（接続先 ${count} 件で失敗）。設定画面でエンドポイントを確認してください。`,
    details,
  };
}

/** 接続テスト (issue #21): 最小リクエストで疎通確認する。 */
export async function testLlmConnection(
  provider: LlmProviderConfig,
  timeoutMs = 15_000,
): Promise<LlmConnectionTestResult> {
  const startedAt = Date.now();
  try {
    const content = await completeOnce(provider, {
      providers: [provider],
      messages: [{ role: "user", content: "ping" }],
      // 推論モデルは reasoning でトークンを使うため 8 では content に届かない
      maxTokens: 96,
      temperature: 0,
      timeoutMs,
    });
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      error: content ? undefined : "empty response",
    };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: errorMessage(e),
    };
  }
}
