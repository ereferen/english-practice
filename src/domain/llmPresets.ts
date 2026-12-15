/**
 * 無料で使える OpenAI 互換エンドポイントのプリセット。
 *
 * 出典: https://github.com/RitOnchain/awesome-free-ai-apis （2026-12-10 時点）
 * ここに載せる値は 2026-12-10 にこのマシンから実際に疎通を確認したもの。
 *   - Kilo AI Gateway : 匿名 200 回/時/IP、ストリーミング可（推奨。kilo-auto/free が応答が素直）
 *   - OVH AI Endpoints: 匿名 2 回/分/モデル
 *   - BlockRun        : キー不要。ただし混雑時は「capacity exhausted」で失敗することがある
 * 無料枠の上限は変わりやすいので、設定画面の接続テストで都度確認する。
 */

export interface LlmPreset {
  id: string;
  /** 設定画面のプルダウンに出す名前 */
  label: string;
  /** OpenAI 互換のベースURL（/chat/completions はアプリが付ける） */
  endpoint: string;
  model: string;
  /** API キーが必要か（false なら空のまま使える） */
  needsKey: boolean;
  /** 制限や注意の一言 */
  note: string;
}

export const LLM_PRESETS: LlmPreset[] = [
  {
    id: "kilo",
    label: "Kilo AI Gateway（無料・匿名OK・推奨）",
    endpoint: "https://ai-gateway.kilo.ai/api/v1",
    model: "kilo-auto/free",
    needsKey: false,
    note: "キー不要。200回/時/IP。空いている無料モデルへ自動で振り分け。",
  },
  {
    id: "ovh",
    label: "OVH AI Endpoints（無料・匿名OK）",
    endpoint: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "gpt-oss-120b",
    needsKey: false,
    note: "キー不要。ただし2回/分/モデルと厳しめ。",
  },
  {
    id: "blockrun",
    label: "BlockRun（無料・キー不要）",
    endpoint: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3.5-lightning",
    needsKey: false,
    note: "キー不要。混雑時は空きが無く失敗することがある。",
  },
  {
    id: "groq",
    label: "Groq（無料枠・要キー）",
    endpoint: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    needsKey: true,
    note: "無料キーが必要。1,000回/日・200Kトークン/日。",
  },
  {
    id: "google",
    label: "Google AI Studio（無料枠・要キー）",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    needsKey: true,
    note: "無料キーが必要。上限はモデルごとに異なる。",
  },
];

export const LLM_PRESETS_SOURCE =
  "https://github.com/RitOnchain/awesome-free-ai-apis";

export function presetById(id: string): LlmPreset | undefined {
  return LLM_PRESETS.find((p) => p.id === id);
}

/** プリセットを設定値へ。キー不要のものは API キーを空にする。 */
export function presetFields(p: LlmPreset): {
  llmApiEndpoint: string;
  llmModel: string;
  llmApiKey: string;
} {
  return {
    llmApiEndpoint: p.endpoint,
    llmModel: p.model,
    llmApiKey: "",
  };
}
