export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  /** Issue #111: error cards render without the read-aloud button.
   *  Issue #159: "note" は話題の開始・切替を示す system の注記行で、学習者の
   *  発言ではない（user バブルとして描画しない・数えない）。 */
  kind?: "error" | "note";
  /** Issue #122: raw diagnostics for error cards, shown behind 詳しく.
   *  Issue #159: note のときは LLM に渡す英語の指示文（本文は日本語の注記）。 */
  details?: string;
  /** Issue #313: LLM に送れなかった自分の発言。バブル自体は残すが、往復数には
   *  数えない（送信failed の印を出し、再読み込み後もその状態を保つ）。 */
  failed?: boolean;
}

export interface ConversationConfig {
  apiEndpoint: string; // e.g. "http://192.168.1.100:11434/v1"
  model: string; // e.g. "deepseek-v4-flash"
  apiKey: string; // may be empty for local LLMs
}

export interface StreamChunk {
  done: boolean;
  content: string | null;
  error: string | null;
}

export const SYSTEM_PROMPT = `You are an English conversation partner for a Japanese learner. Follow these rules:

1. Always respond in English.
2. Keep replies natural and conversational, suitable for a CEFR B1-B2 learner.
3. After each response, optionally include ONE short follow-up question to keep the conversation going.
4. If the learner makes a grammar mistake, gently model the correct usage in your reply — do NOT explicitly correct them unless asked.
5. Keep responses concise (1-3 sentences).
6. Occasionally introduce new vocabulary naturally in context, and use parentheses to give the Japanese translation: (和訳).
7. Stay in character as a friendly conversation partner — not a tutor, not a dictionary.`;

/**
 * Issue #147: 会話の入口がフリーチャットしか無く、毎回ネタを自分で振る必要が
 * あった（ペルソナ aki の要望）。話題プリセットを選ぶと
 *   1. system プロンプトに「話題・相手役・進め方」を足す
 *   2. 相手から話を振ってもらう最初のひと言を送る
 * の 2 つで「丸投げ」を無くす。
 */
export interface ConversationTopic {
  /** 安定 ID（テスト・保存用） */
  id: string;
  /** UI のボタンに出る日本語ラベル */
  label: string;
  emoji: string;
  /** system プロンプトに足す相手役・進め方の指示（英語） */
  directive: string;
  /** 話題を選んだときに送る最初のひと言（学習者役・英語） */
  opener: string;
  /** 会話の途中でこの話題に切り替えるときのひと言（学習者役・英語） */
  switchLine: string;
}

export const CONVERSATION_TOPICS: ConversationTopic[] = [
  {
    id: "gaming",
    label: "ゲーム",
    emoji: "🎮",
    directive:
      "Play the role of a friendly teammate you would meet on a North American " +
      "online game server. The learner picked up English on those servers. Talk " +
      "about what you are both playing: favorite titles, loadouts, party roles, " +
      "recent patches, and why you log in. Use casual gamer vocabulary " +
      "(queue, loadout, nerf, GG) naturally, not as a glossary.",
    opener: "Hey, I've been playing a lot of co-op games lately. What are you playing?",
    switchLine: "Actually, let's talk about games for a bit.",
  },
  {
    id: "travel",
    label: "旅行",
    emoji: "✈️",
    directive:
      "Play the role of a well-travelled friend who loves hearing about trips. " +
      "Talk about places you have been, food you ate, and small things that went " +
      "wrong on the road. Keep it concrete (a city, a dish, a delay) instead of " +
      "asking for abstract opinions.",
    opener: "I'm thinking about my next trip. Where would you want to go?",
    switchLine: "Let's talk about travel for a while.",
  },
  {
    id: "work",
    label: "仕事の雑談",
    emoji: "💼",
    directive:
      "Play the role of a friendly coworker on a mixed international team. Start " +
      "from ordinary small talk (weekend, workload, remote work, coffee) and " +
      "gradually move toward work English the learner will actually need: standups, " +
      "deadlines, asking for clarification in a meeting, politely disagreeing. " +
      "One step at a time — never jump straight into interview-style questions.",
    opener: "How's your week going so far — busy or pretty calm?",
    switchLine: "Can we switch to work small talk for a while?",
  },
  {
    id: "selfintro",
    label: "自己紹介",
    emoji: "🙋",
    directive:
      "Play the role of someone you have just met at a meetup. Ask about name, " +
      "hometown, hobbies, and what they do, in that order. This is practice for " +
      "first-meeting English, so react naturally to each answer before asking the " +
      "next thing.",
    opener: "Hi, I don't think we've met. I'm Alex — what's your name?",
    switchLine: "Let's go back to introductions for a minute.",
  },
  /**
   * Issue #352: 会話の入口が「仕事の雑談」止まりで、会議で一言言う・進捗を報告する
   * という仕事英語の次の段に進めなかった（ペルソナ aki）。雑談の延長ではなく、
   * 場面と役割を固定した短いロールプレイを 3 つ足す。
   */
  {
    id: "meeting",
    label: "会議で一言",
    emoji: "🗣️",
    directive:
      "Play the role of a colleague in a small online team meeting (five people). " +
      "You are the one who raises proposals. In one sentence, put a concrete " +
      "proposal on the table (moving a deadline, changing an approach, dropping a " +
      "feature), then ask the learner directly what they think. Push for a ONE-LINE " +
      "opinion with a reason — agree or disagree — and model polite disagreement " +
      "in your own replies (\"I see your point, but...\"). Do not let the learner " +
      "stay vague; if their answer is only \"yes\" or \"no\", ask \"why?\" once.",
    opener:
      "Quick one before we wrap up — we're thinking of moving the release to Friday. What's your take?",
    switchLine: "Can we do a quick meeting practice? You give me a proposal.",
  },
  {
    id: "progress",
    label: "進捗報告",
    emoji: "📊",
    directive:
      "Play the role of the learner's manager in a two-minute daily standup. Ask " +
      "for a short report in this order: what they finished, what is next, and any " +
      "blocker. After their report, ask exactly one follow-up about a date, a risk, " +
      "or a blocker. Keep the exchange to standup length — no long speeches. Model " +
      "useful reporting phrases naturally in your replies (\"by end of day\", \"on " +
      "track\", \"blocked on\").",
    opener:
      "Morning! Let's keep this short — what did you get done yesterday?",
    switchLine: "Let's practice a standup report for a minute.",
  },
  {
    id: "request",
    label: "同僚に頼む",
    emoji: "🤝",
    directive:
      "Play the role of a busy but friendly teammate. The learner needs to ask you " +
      "a favor (review a document, join a call, take over a small task). Respond " +
      "naturally: ask what exactly is needed and by when, and negotiate the " +
      "deadline realistically. If their request is very direct, still help, but " +
      "model a softer phrasing in your own reply (\"Would you mind...?\", \"Could " +
      "you possibly...?\"). One favor per exchange.",
    opener: "Hey, you caught me between meetings — what do you need?",
    switchLine: "I need to practice asking a coworker for help.",
  },
];

/**
 * Issue #147: 話題が未選択なら従来どおりの `SYSTEM_PROMPT`。
 * 選択されていれば「相手がリードする」ルールを足す（アドリブが弱い learner が
 * 話題を振り続けなくて済むようにする）。
 */
export function buildSystemPrompt(topic: ConversationTopic | null): string {
  if (!topic) return SYSTEM_PROMPT;
  return `${SYSTEM_PROMPT}

--- Topic mode: ${topic.label} ---
${topic.directive}

How to lead this conversation:
- You keep it moving. The learner is weak at improvising, so never wait for them
  to invent a topic.
- Ask exactly ONE open question per reply, then stop and let them answer.
- If their answer is short, ask one easy follow-up (why / how / what happened
  next) before moving on.
- Every 3-4 replies, work in one idiom or collocation you would really use in
  this situation, with a short Japanese gloss in parentheses.`;
}

let messageIdCounter = 0;
export function createMessageId(): string {
  messageIdCounter += 1;
  return `msg_${Date.now()}_${messageIdCounter}`;
}

export function createUserMessage(content: string): ChatMessage {
  return {
    id: createMessageId(),
    role: "user",
    content,
    createdAt: new Date().toISOString(),
  };
}

export function createAssistantMessage(
  content: string,
  kind?: "error",
): ChatMessage {
  return {
    id: createMessageId(),
    role: "assistant",
    content,
    createdAt: new Date().toISOString(),
    ...(kind ? { kind } : {}),
  };
}

/**
 * Issue #159: 話題の開始・切替は「学習者が打った発言」ではない。user バブルとして
 * 積むと、打っていない英語が保存ログ・抽出（この会話から学ぶ）・往復数に混ざる
 * （ペルソナ aki の指摘）。system の注記行として残し、LLM には details に入れた
 * 英語の指示として渡す。
 */
export function createNoteMessage(
  content: string,
  llmInstruction: string,
): ChatMessage {
  return {
    id: createMessageId(),
    role: "system",
    content,
    createdAt: new Date().toISOString(),
    kind: "note",
    details: llmInstruction,
  };
}

/** Issue #159: ログに出す注記（日本語・発言ではないことが一目で分かる形） */
export function topicNoteContent(
  t: ConversationTopic,
  starting: boolean,
): string {
  return starting
    ? `— 話題「${t.emoji} ${t.label}」で会話を開始 —`
    : `— 話題を「${t.emoji} ${t.label}」に切り替え —`;
}

/** Issue #159: LLM には「学習者の発言」ではなく system 指示として渡す */
export function topicNoteInstruction(
  t: ConversationTopic,
  starting: boolean,
): string {
  return starting
    ? `[Topic start] The learner selected the topic "${t.label}". Start the ` +
        `conversation yourself: open with ONE short natural line as the partner ` +
        `(for example: "${t.opener}"), then stop and let the learner answer. ` +
        `Never wait for them to invent a topic.`
    : `[Topic switch] The learner wants to change the topic to "${t.label}". ` +
        `Acknowledge it in ONE short line as the partner, then ask exactly ONE ` +
        `open question about the new topic.`;
}

function buildPayload(messages: ChatMessage[], config: ConversationConfig) {
  return {
    model: config.model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      ...messages.map((m) => ({ role: m.role, content: m.content })),
    ],
    stream: false,
    temperature: 0.7,
    max_tokens: 512,
  };
}

/**
 * Send a chat completion request (non-streaming).
 * Returns the full assistant reply.
 */
export async function sendChatMessage(
  messages: ChatMessage[],
  config: ConversationConfig,
  abortSignal?: AbortSignal,
): Promise<string> {
  const url = `${config.apiEndpoint.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(buildPayload(messages, config)),
    signal: abortSignal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `LLM API error (${response.status}): ${body.slice(0, 500)}`,
    );
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("LLM API returned unexpected response format");
  }
  return content;
}

/**
 * Send a chat completion request with SSE streaming.
 * Calls `onChunk` for each content token as it arrives.
 * Returns the full assembled message.
 */
export async function sendChatMessageStream(
  messages: ChatMessage[],
  config: ConversationConfig,
  onChunk: (chunk: string) => void,
  abortSignal?: AbortSignal,
): Promise<string> {
  const url = `${config.apiEndpoint.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const payload = buildPayload(messages, config);
  payload.stream = true;

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: abortSignal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `LLM API error (${response.status}): ${body.slice(0, 500)}`,
    );
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("LLM API response body is not readable");
  }

  const decoder = new TextDecoder();
  let fullContent = "";
  let buffer = "";

  try {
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
            onChunk(delta);
          }
        } catch {
          // skip malformed SSE lines
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  return fullContent;
}
