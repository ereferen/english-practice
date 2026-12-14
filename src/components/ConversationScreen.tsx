import { Fragment, useEffect, useRef, useState, useCallback } from "react";
import type { AppState, Action } from "../app/types";
import {
  MAX_CONVERSATION_SESSIONS,
  type StorageProvider,
} from "../storage/types";
import {
  type ChatMessage,
  type ConversationTopic,
  CONVERSATION_TOPICS,
  buildSystemPrompt,
  createUserMessage,
  createAssistantMessage,
  createNoteMessage,
  topicNoteContent,
  topicNoteInstruction,
} from "../domain/conversation";
import {
  DEFAULT_LLM_TIMEOUT_MS,
  type LlmProviderConfig,
  friendlyLlmError,
  llmReadiness,
  providersFromSettings,
  requestLlmChat,
  splitSendError,
} from "../domain/llm";
import {
  type ExtractedContent,
  CONVERSATION_DECK_ID,
  ExtractionError,
  buildConversationDeck,
  dedupeExtracted,
  extractContentWithLlm,
  mergeIntoConversationDeck,
  needsSourceWarning as domainNeedsSourceWarning,
  isFutileCorrection,
  normalizeTermKey,
} from "../domain/conversationExtract";
import { diffWords } from "../domain/wordDiff";
import { MIN_QUIZ_WORDS, containsJapanese } from "../content/loader";
import {
  HintFormatError,
  applyHint,
  requestReplyHints,
} from "../domain/conversationHints";
import { partOfSpeechLabel } from "../domain/partOfSpeech";
import {
  type DeckWordHit,
  type WordMeaning,
  WordLookupError,
  findDeckWord,
  isHardWord,
  lookupWordWithLlm,
  tokenizeForLookup,
} from "../domain/wordLookup";
import { deckSchema } from "../content/schema";
import type { Deck } from "../content/schema";
import { speak } from "../domain/speech";
import { useSpeechSupport } from "../domain/useSpeechSupport";
import { useSpeechFeedback } from "../app/useSpeechFeedback";
import { useConversationSession } from "../app/useConversationSession";
import TalkSprite from "./TalkSprite";
import ConfirmDialog from "./ConfirmDialog";
import WordPopover, { type WordAddState } from "./WordPopover";
import styles from "./ConversationScreen.module.css";
import popoverStyles from "./WordPopover.module.css";

interface Props {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  storage: StorageProvider;
}

/**
 * Issue #245: 語シークパネルの状態。msgId + word で「どの発言のどの語か」を持ち、
 * 別の語を押したら前のパネルを置き換える。
 */
interface WordLookupState {
  msgId: string;
  word: string;
  /** Issue #323: タップした語の元表記（大小文字を保持）。表示にだけ使う */
  display: string;
  sentence: string;
  status: "loading" | "ready" | "error";
  meaning: WordMeaning | null;
  error: string | null;
  errorDetails: string | null;
  /** 既存デッキで見つかった場合のデッキ名 */
  fromDeck: string | null;
  addState: WordAddState;
  /** Issue #344: 直前に追加したデッキ（パネルに「どこへ入ったか」を出す） */
  addDeckTitle: string | null;
  addDeckId: string | null;
  /** Issue #344: 追加した語。デッキを開いたときにその語まで移動する */
  addWordId: string | null;
  addError: string | null;
}

const TYPE_LABELS: Record<ExtractedContent["type"], string> = {
  vocabulary: "語彙",
  expression: "表現",
  "grammar-correction": "文法訂正",
};

// Issue #151: 抽出デッキのレベルを追加時に選べるようにした
const LEVEL_OPTIONS: { value: Deck["level"]; label: string }[] = [
  { value: "beginner", label: "初級" },
  { value: "intermediate", label: "中級" },
  { value: "advanced", label: "上級" },
];

/** Issue #148: topicId から話題オブジェクトを引く（未知の ID はフリー扱い） */
function topicFromId(id: string | null | undefined): ConversationTopic | null {
  if (!id) return null;
  return CONVERSATION_TOPICS.find((t) => t.id === id) ?? null;
}

/** Issue #148: セッション一覧に出す日付（日付で選べれば十分、というペルソナ要望） */
function formatSessionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Issue #238 / #273: 元の発言に語句の根拠が見つからない学習項目。
 * 判定本体はドメイン側（conversationExtract.needsSourceWarning）に置き、
 * 既定チェックの組み立てと警告表示の両方で同じものを使う。
 */
function needsSourceWarning(item: ExtractedContent): boolean {
  return domainNeedsSourceWarning(item);
}

export default function ConversationScreen({
  state,
  dispatch,
  storage,
}: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  // Issue #147: 選択中の話題（null = 従来のフリーチャット）
  const [topic, setTopic] = useState<ConversationTopic | null>(null);
  const [providers, setProviders] = useState<LlmProviderConfig[]>([]);
  const [configError, setConfigError] = useState<string | null>(null);
  // Issue #111: banner shown ⇒ sending is pointless; gate the composer on it
  // so the user goes to Settings *before* wasting a round-trip.
  const [needsConfig, setNeedsConfig] = useState(false);
  // Issue #374: 設定の読み込み中は providers が空なので「未設定」と同じ見た目になり、
  // 有効時のプレースホルダが出て「押しても効かない入力欄」に見えていた。
  // 読み込み完了を区別して、その間は理由を出す。
  const [configLoaded, setConfigLoaded] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  // Issue #73: last failed user text + flag so the error card can offer 再送/設定へ
  const [failedSendText, setFailedSendText] = useState<string | null>(null);
  // Issue #166: 失敗時に入れた「自分の発言」と「エラーカード」の id。再送時に
  // これらをログから取り除いてから送り直す（二重化・エラーカード残留の防止）。
  const [failedSendIds, setFailedSendIds] = useState<string[]>([]);
  // Issue #47 / #83 / #287: 読み上げの進行状態は hook に持たせる
  const speechAvail = useSpeechSupport();
  const handleSpeechUnavailable = useCallback(() => {
    setMessages((prev) => [
      ...prev,
      createAssistantMessage(
        "⚠ このブラウザは音声未対応です（TTSボイスがありません）",
        "error",
      ),
    ]);
  }, []);
  const { speakingId, speakById, autoSpeak } = useSpeechFeedback({
    available: speechAvail === "ready",
    onUnavailable: handleSpeechUnavailable,
  });
  // Issue #19: conversation content extraction (LLM提案 → ユーザー承認でデッキ保存)
  const [extracting, setExtracting] = useState(false);
  const [extracted, setExtracted] = useState<ExtractedContent[] | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  // Issue #188: 生のスキーマエラーは「詳しく（技術情報）」に隠す。
  const [extractErrorDetails, setExtractErrorDetails] = useState<string | null>(
    null,
  );
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  // Issue #141: 追加直後にそのまま学習へ入れるようにする（デッキを探し直す4タップを無くす）
  const [savedDeck, setSavedDeck] = useState<{
    deckId: string;
    lessonId: string;
    count: number;
    // Issue #186: レッスン総語数。4語未満ならクイズではなくカードへ送る
    // （3語以下で「今すぐ学習」が「クイズがありません」の行き止まりになっていた）。
    wordCount: number;
  } | null>(null);
  const extractControllerRef = useRef<AbortController | null>(null);
  // Issue #234: 会話中に詰まったときの「こう返せます」候補。押したときだけ生成する。
  const [hints, setHints] = useState<string[]>([]);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [hintError, setHintError] = useState<string | null>(null);
  // Issue #240: 失敗理由だけでなく、LLM の生の返答も「詳しく」に残す
  const [hintErrorDetails, setHintErrorDetails] = useState<string | null>(null);
  const hintControllerRef = useRef<AbortController | null>(null);
  // Issue #343: 日本語のまま送ろうとした入力を保持し、送信前に英語へ
  // 言い直す導線を出す（aki は詰まると日本語が出る）。
  const [japaneseDraft, setJapaneseDraft] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // Issue #301: 抽出パネルは会話領域の末尾に描画されるため、スマホでは
  // 開いた瞬間に画面外（下）に隠れて「押しても何も起きない」ように見えた。
  const extractPanelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // Issue #287: セッションの復元・保存・切替は hook に持たせる。
  // 抽出パネルや保存メッセージはセッションを跨いで残さないので、
  // 「一時表示を消す」口だけ画面側から渡す。
  const resetTransientPanels = useCallback(() => {
    setStreamingContent("");
    setExtracted(null);
    setExtractError(null);
    setSavedMessage(null);
    setSavedDeck(null);
  }, []);

  const {
    sessionId,
    sessions,
    sessionPickerOpen,
    restoreNotice,
    setRestoreNotice,
    toggleSessionPicker,
    closeSessionPicker,
    handleSelectSession,
    clearCurrentSession,
    archiveCurrentSession,
    startNewSession,
  } = useConversationSession({
    storage,
    messages,
    input,
    topic,
    setMessages,
    setInput,
    setTopic,
    onResetExtras: resetTransientPanels,
  });

  // Load config on mount
  useEffect(() => {
    let mounted = true;
    (async () => {
      const settings = await storage.loadSettings();
      if (!mounted) return;
      const chain = providersFromSettings(settings);
      // Issue #209: 判定は llmReadiness() に集約（補充問題・弱点分析と同じ）.
      const readiness = llmReadiness(settings);
      setConfigError(readiness.message);
      setNeedsConfig(!readiness.ready);
      setProviders(chain);
      setConfigLoaded(true);
    })();
    return () => {
      mounted = false;
    };
  }, [storage]);

  // Scroll to bottom on new messages
  // Issue #325: 初回マウント／会話復元の直後は smooth だと、復元バナーや設定読み込みの
  // 再レイアウトでスクロールが中断され、先頭のまま止まる。初回だけは即時（auto）で
  // 最下部へ寄せ、レイアウト確定後にもう一度合わせる。以降の新規発言は smooth のまま。
  const didInitialScrollRef = useRef(false);
  useEffect(() => {
    if (messages.length === 0 && !streamingContent) return;
    const initial = !didInitialScrollRef.current;
    const scroll = () => {
      messagesEndRef.current?.scrollIntoView({
        behavior: initial ? "auto" : "smooth",
        block: "end",
      });
    };
    scroll();
    if (!initial) return;
    didInitialScrollRef.current = true;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(scroll);
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [messages, streamingContent, restoreNotice]);

  // Issue #301: 抽出パネル／エラーカードが出たら、その先頭が見える位置まで寄せる。
  // 以前はパネル先頭が可視 0px（390×844 で top=674、領域の下端 657）で、
  // 押した側からは「壊れてる」に見えていた。block:"start" で見出しを上端へ。
  useEffect(() => {
    if (!extracted && !extractError) return;
    extractPanelRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, [extracted, extractError]);

  // Cancel on unmount
  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      extractControllerRef.current?.abort();
    };
  }, []);

  const sendMessage = useCallback(
    // Issue #147: topicOverride を渡せるようにした理由 — 話題ボタンの押下で
    // setTopic と送信を同じ tick で行うと、この useCallback が掴んでいる
    // topic はまだ古い値。system プロンプトに新しい話題を確実に載せるため、
    // 押した話題をそのまま渡す。
    // Issue #159: note を渡したときは学習者の発言ではなく system の注記行を
    // 積む（話題の開始・切替）。user バブルとして積むと、打っていない英語が
    // 保存ログ・抽出・往復数に混ざる。
    // Issue #248: resetHistory は「話題を変えて新しいセッションを始める」用。
    // setMessages([]) した直後はこの useCallback がまだ古い messages を掴んで
    // いるので、履歴を明示的に空にして LLM に前の話題を渡さない。
    async (
      overrideText?: string,
      topicOverride?: ConversationTopic | null,
      note?: { content: string; instruction: string },
      pruneIds?: string[],
      resetHistory?: boolean,
    ) => {
      const text = (overrideText ?? input).trim();
      if (!note && !text) return;
      if (providers.length === 0 || needsConfig) return;

      const activeTopic = topicOverride ?? topic;

      const nextMsg = note
        ? createNoteMessage(note.content, note.instruction)
        : createUserMessage(text);
      // Issue #166: 再送時は失敗した user バブルとエラーカードを履歴から除いてから
      // 積み直す。そうしないと自分の発言が二重に残り、エラーカードも居座る。
      const base = resetHistory
        ? []
        : pruneIds && pruneIds.length
          ? messages.filter((m) => !pruneIds.includes(m.id))
          : messages;
      const updated = [...base, nextMsg];
      setMessages(updated);
      if (!note) setInput("");
      setFailedSendText(null);
      setFailedSendIds([]);
      setLoading(true);
      setStreamingContent("");

      const controller = new AbortController();
      controllerRef.current = controller;

      try {
        const result = await requestLlmChat({
          providers,
          messages: [
            { role: "system", content: buildSystemPrompt(activeTopic) },
            ...updated.map((m) =>
              // Issue #159: 注記行は表示用の日本語ではなく、LLM への英語指示を送る
              m.kind === "note" && m.details
                ? { role: "system" as const, content: m.details }
                : { role: m.role, content: m.content },
            ),
          ],
          onChunk: (chunk) => {
            setStreamingContent((prev) => prev + chunk);
          },
          signal: controller.signal,
        });
        const assistantMsg = createAssistantMessage(result.content);
        setMessages((prev) => [...prev, assistantMsg]);
        setStreamingContent("");

        // Auto-speak the response (issue #47: track it for the gold badge)
        // Issue #83: only show the badge if an utterance actually queued.
        autoSpeak(assistantMsg.id, result.content);
      } catch (e: unknown) {
        if (e instanceof Error && e.name === "AbortError") return;
        const rawMsg = e instanceof Error ? e.message : String(e);
        // Issue #111: requestLlmChat failures are already mapped to
        // action-linked wording in domain/llm (friendlyLlmError); keep the
        // local Failed-to-fetch mapping for errors thrown elsewhere.
        // Issue #122: the raw combined string was engineer-facing; show a
        // short summary card and tuck the diagnostics behind 詳しく.
        const mapped = rawMsg.includes("Failed to fetch")
          ? `LLM応答がありません（1件のプロバイダに失敗）。設定を確認してください。\n${friendlyLlmError(rawMsg)}`
          : rawMsg;
        const { summary, details } = splitSendError(mapped);
        setStreamingContent("");
        // Issue #73: remember the failed text so 再送 works without retyping.
        setFailedSendText(text);
        // Issue #111: kind="error" renders the card without read-aloud.
        // Issue #122: details go on the message for the 詳しく disclosure.
        const errorMsg = {
          ...createAssistantMessage(summary, "error"),
          details,
        };
        // Issue #166: 再送で置き換える対象（自分の発言 + エラーカード）を覚える。
        setFailedSendIds(note ? [errorMsg.id] : [nextMsg.id, errorMsg.id]);
        // Issue #313: 届かなかった発言はログに残るので、送信失敗の印を付けて
        // 往復数・抽出の対象から外す（再読み込み後も印が残る）。
        if (!note) {
          setMessages((prev) =>
            prev.map((m) => (m.id === nextMsg.id ? { ...m, failed: true } : m)),
          );
        }
        setMessages((prev) => [...prev, errorMsg]);
      } finally {
        setLoading(false);
        controllerRef.current = null;
        // Issue #157: 入力欄は loading 中も disabled にしないので、ここでの
        // フォーカスは基本そのまま残る。念のため（モバイルのキーボードなどで
        // 外れた場合の）復帰として残しておく。
        inputRef.current?.focus();
      }
    },
    [input, providers, messages, needsConfig, topic],
  );

  // Issue #343: 日本語を含む入力をそのまま LLM に渡していた。送る前に気づける
  // ようにし、「このまま送る」を選ばない限りは送らない（英語で言い直す猶予）。
  const submitMessage = useCallback(() => {
    const text = input.trim();
    if (!text) return;
    if (containsJapanese(text)) {
      setJapaneseDraft(text);
      return;
    }
    setJapaneseDraft(null);
    void sendMessage();
  }, [input, sendMessage]);

  const sendJapaneseAnyway = () => {
    if (!japaneseDraft) return;
    const text = japaneseDraft;
    setJapaneseDraft(null);
    setInput("");
    void sendMessage(text);
  };

  /**
   * Issue #147: 話題ボタン。空ログなら相手に振ってもらう最初のひと言を送り、
   * 会話中なら「話題を変えたい」と伝える。設定未完了のときは送らずに話題だけ
   * 選択状態にする（設定後にその話題で始められる）。
   * Issue #167: 設定未完了のときはチップを押しても何も起きないのに「話題:」見出し
   * だけ切り替わって「選べた」と誤解させていた。未設定ならチップを disabled にし、
   * 理由を出す（見出しを切り替えない）。
   */
  const topicsDisabled = providers.length === 0 || needsConfig;

  /**
   * Issue #248: 話題を切り替えるときは、今の会話を「過去のセッション」として
   * 退避してから新しいセッションを始める。以前は同じスレッドに区切り行が
   * 1本入るだけで、LLM にも前の話題の履歴がそのまま渡り、過去のセッション
   * 一覧でも1本にまとまっていた。
   */
  const startTopic = (t: ConversationTopic) => {
    setTopic(t);
    if (providers.length === 0 || needsConfig || loading) return;
    // Issue #248: 会話の途中で別の話題を選んだら、新しいセッションで始める。
    const hasConversation = messages.some((m) => m.kind !== "note");
    const switching = hasConversation && topic?.id !== t.id;
    if (switching) {
      // Issue #274: 確認ダイアログまでは要らないが、消える前に一言は出す
      // （保存できたのか、枠を食わずに捨てたのかを黙ってやらない）。
      const archived = archiveCurrentSession();
      setMessages([]);
      setInput("");
      resetTransientPanels();
      setRestoreNotice(
        archived
          ? `💾 前の会話は「🕘 過去のセッション」に保存しました。話題「${t.emoji} ${t.label}」に切り替えます。`
          : `話題「${t.emoji} ${t.label}」に切り替えます。`,
      );
      closeSessionPicker();
      startNewSession();
      // Issue #159: 開始も切替も「学習者が打った発言」ではないので、user バブルでは
      // なく system の注記行を積み、LLM には英語の指示として渡す。
      // 新しいセッションなので履歴は空から（前の話題を引きずらない）。
      void sendMessage(
        undefined,
        t,
        {
          content: topicNoteContent(t, true),
          instruction: topicNoteInstruction(t, true),
        },
        undefined,
        true,
      );
      return;
    }
    // Issue #159: 開始も切替も「学習者が打った発言」ではないので、user バブルでは
    // なく system の注記行を積み、LLM には英語の指示として渡す。
    const starting = !hasConversation;
    void sendMessage(undefined, t, {
      content: topicNoteContent(t, starting),
      instruction: topicNoteInstruction(t, starting),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      // Issue #157: 送信中は Enter を無視する。入力欄を disabled にすると
      // ブラウザがフォーカスを外してしまい、毎回クリックし直す羽目になる。
      // 入力欄は有効のまま残し、送信の多重実行だけをここで止める。
      if (loading) return;
      submitMessage();
    } else if (e.key === "Escape") {
      setInput("");
    }
  };

  const handleStop = () => {
    controllerRef.current?.abort();
    setLoading(false);
    setStreamingContent("");
  };

  // Issue #150: 「何が消えるか」を往復数で示す（user の発話数 = 往復数）
  // Issue #313: 送信に失敗した発言は往復に数えない。
  const userTurns = messages.filter(
    (m) => m.role === "user" && !m.failed,
  ).length;

  // Issue #150: 削除確認はブラウザ標準 confirm ではなくアプリ内モーダルで行う。
  const [confirmingClear, setConfirmingClear] = useState(false);

  // Issue #151: 抽出デッキのレベルを追加時に選ぶ。null の間は既存デッキの
  // レベル（無ければ intermediate）を選択中として扱う。
  const [selectedLevel, setSelectedLevel] = useState<Deck["level"] | null>(
    null,
  );
  const existingConversationDeck = state.decks.find(
    (d) => d.deckId === CONVERSATION_DECK_ID,
  );
  const deckLevel =
    selectedLevel ?? existingConversationDeck?.level ?? "intermediate";

  const handleClear = () => {
    setConfirmingClear(true);
  };

  const handleClearConfirmed = () => {
    setConfirmingClear(false);
    clearCurrentSession();
  };

  // --- Issue #19: 会話ログから学習コンテンツを抽出（提案→承認でデッキ保存） ---

  const handleExtract = useCallback(async () => {
    if (providers.length === 0 || extracting) return;
    setExtracting(true);
    setExtractError(null);
    setExtractErrorDetails(null);
    setSavedMessage(null);
    setSavedDeck(null);
    const controller = new AbortController();
    extractControllerRef.current = controller;
    try {
      const items = await extractContentWithLlm({
        providers,
        messages,
        signal: controller.signal,
      });
      // 既存デッキ（bundled + 会話抽出）の全termと重複チェック
      const existingTerms = state.decks.flatMap((d) =>
        d.lessons.flatMap((l) => l.words.map((w) => w.term)),
      );
      const fresh = dedupeExtracted(items, existingTerms);
      if (fresh.length === 0) {
        setExtracted(null);
        setExtractError(
          items.length > 0
            ? "見つけた語彙はすべて既存デッキにありました。"
            : "この会話から抽出できる項目はありませんでした。",
        );
      } else {
        setExtracted(fresh);
        // Issue #238: 元の発言に根拠が見つからない項目（幻覚の疑い）は
        // 既定でチェックOFF。押せば入れられるが、既定は追加しない側に倒す。
        setChecked(
          new Set(
            fresh
              .map((item, i) =>
                needsSourceWarning(item) || isFutileCorrection(item) ? -1 : i,
              )
              .filter((i) => i >= 0),
          ),
        );
      }
    } catch (e: unknown) {
      if (e instanceof Error && e.name === "AbortError") return;
      // Issue #188: ExtractionError は技術情報を details に分離して持つ。
      if (e instanceof ExtractionError) {
        setExtractError(e.message);
        setExtractErrorDetails(e.details ?? null);
      } else {
        setExtractError(e instanceof Error ? e.message : String(e));
        setExtractErrorDetails(null);
      }
    } finally {
      setExtracting(false);
      extractControllerRef.current = null;
    }
  }, [providers, messages, extracting, state.decks]);

  const toggleItem = (i: number) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  // --- Issue #234: 会話中に詰まったときの返答案（押したときだけ生成） ---

  // 新しい発言が入ったら、前の候補は古い文脈なので捨てる。
  useEffect(() => {
    setHints([]);
    setHintError(null);
    setHintErrorDetails(null);
  }, [messages.length]);

  const handleHint = useCallback(async () => {
    if (providers.length === 0 || hintsLoading) return;
    if (!messages.some((m) => m.role === "assistant" && m.kind !== "error")) {
      setHintError("相手の発言がまだありません。");
      return;
    }
    setHintsLoading(true);
    setHintError(null);
    setHintErrorDetails(null);
    const controller = new AbortController();
    hintControllerRef.current = controller;
    try {
      const next = await requestReplyHints({
        providers,
        messages,
        topic: topic ?? undefined,
        signal: controller.signal,
      });
      if (next.length === 0) {
        setHintError(
          "ヒントを作れませんでした。LLMの返答が空でした。もう一度押すか、話題を変えてみてください。",
        );
      }
      setHints(next);
    } catch (e: unknown) {
      if (e instanceof Error && e.name === "AbortError") return;
      // Issue #240: 「形式が違う」失敗は理由を言い、生の返答を折りたたみに残す
      if (e instanceof HintFormatError) {
        setHintError(`${e.message} もう一度押すか、話題を変えてみてください。`);
        setHintErrorDetails(e.raw.slice(0, 400));
      } else {
        setHintError(
          friendlyLlmError(e instanceof Error ? e.message : String(e)),
        );
        setHintErrorDetails(null);
      }
    } finally {
      setHintsLoading(false);
      hintControllerRef.current = null;
    }
  }, [providers, messages, topic, hintsLoading]);

  // 候補チップは入力欄に入れるだけ（送信は本人が決める）。
  const useHint = (hint: string) => {
    setInput((prev) => applyHint(prev, hint));
    setHints([]);
    setJapaneseDraft(null);
    inputRef.current?.focus();
  };

  const handleSaveExtracted = useCallback(async () => {
    if (!extracted) return;
    const approved = extracted.filter((_, i) => checked.has(i));
    if (approved.length === 0) return;
    try {
      const now = new Date().toISOString();
      const existingRecord = existingConversationDeck;
      // Issue #151: 追加時に選んだレベル（未選択なら既存デッキのレベル）
      const level = deckLevel;
      let deck;
      if (existingRecord) {
        const merged = mergeIntoConversationDeck(existingRecord, approved, {
          now,
          level,
        });
        deck = merged.deck;
      } else {
        deck = buildConversationDeck(approved, { now, level });
      }
      // 保存前にスキーマ再検証（LLM由来データを決して素で入れない）
      const parsed = deckSchema.safeParse(deck);
      if (!parsed.success) {
        setExtractError("デッキの保存データを検証できませんでした。");
        setExtractErrorDetails(
          `デッキ検証に失敗しました: ${parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .slice(0, 2)
            .join(" / ")}`,
        );
        return;
      }
      const updatedDecks = existingRecord
        ? state.decks.map((d) =>
            d.deckId === parsed.data.deckId ? parsed.data : d,
          )
        : [...state.decks, parsed.data];
      await storage.saveUserDeck({
        deckId: parsed.data.deckId,
        deck: parsed.data,
        sourceTurns: messages.length,
        createdAt: now,
        updatedAt: now,
      });
      dispatch({ type: "setDecks", decks: updatedDecks });
      // Issue #238: 根拠が見つからず除外した件数を結果に出す
      const unverifiedSkipped = extracted.filter(
        (item, i) => needsSourceWarning(item) && !checked.has(i),
      ).length;
      setSavedMessage(
        `✓ ${approved.length} 件を「${parsed.data.title}」に追加しました。${
          unverifiedSkipped > 0
            ? `（根拠が見つからない ${unverifiedSkipped} 件は除外しました）`
            : ""
        }`,
      );
      // Issue #141: 追加した語にその場で入れるよう、遷移先（デッキ/レッスン）を覚えておく
      const firstLesson = parsed.data.lessons[0];
      setSavedDeck(
        firstLesson
          ? {
              deckId: parsed.data.deckId,
              lessonId: firstLesson.lessonId,
              count: approved.length,
              // Issue #186: クイズ可否は「追加した語数」ではなくレッスン総語数で決まる
              wordCount: firstLesson.words.length,
            }
          : null,
      );
      setExtracted(null);
      setExtractError(null);
      setExtractErrorDetails(null);
      setSelectedLevel(null);
    } catch (e: unknown) {
      setExtractError(e instanceof Error ? e.message : String(e));
      setExtractErrorDetails(null);
    }
  }, [
    extracted,
    checked,
    existingConversationDeck,
    deckLevel,
    messages,
    storage,
    dispatch,
  ]);

  // --- Issue #245: 相手メッセージ中の語をタップして意味を引く ---

  const [wordLookup, setWordLookup] = useState<WordLookupState | null>(null);
  // 同じ語を何度もタップしたときに LLM を呼び直さないための控え（言葉→語義）
  const lookupCacheRef = useRef(new Map<string, WordMeaning>());
  const lookupControllerRef = useRef<AbortController | null>(null);

  const closeWordLookup = useCallback(() => {
    lookupControllerRef.current?.abort();
    lookupControllerRef.current = null;
    setWordLookup(null);
  }, []);

  /** 既存デッキの Word を、語義パネルが期待する形へ寄せる */
  const meaningFromDeckWord = (hit: DeckWordHit): WordMeaning => {
    const example = hit.word.examples[0];
    return {
      term: hit.word.term,
      reading:
        hit.word.reading && hit.word.reading !== "—"
          ? hit.word.reading
          : undefined,
      meaning: hit.word.meaning,
      example: example?.en ?? "",
      exampleJa: example?.ja,
      partOfSpeech: hit.word.partOfSpeech,
    };
  };

  const handleLookupWord = useCallback(
    (msg: ChatMessage, word: string, display: string = word) => {
      // 同じ語をもう一度押したら閉じる（開閉トグル）
      if (wordLookup?.msgId === msg.id && wordLookup.word === word) {
        closeWordLookup();
        return;
      }
      lookupControllerRef.current?.abort();
      lookupControllerRef.current = null;

      const base = {
        msgId: msg.id,
        word,
        display,
        sentence: msg.content,
        errorDetails: null,
        addState: "idle" as WordAddState,
        addDeckTitle: null,
        addDeckId: null,
        addWordId: null,
        addError: null,
      };

      // 1) 既存デッキに同じ語があれば LLM を使わない（速い・オフラインでも動く）
      const hit = findDeckWord(state.decks, word);
      if (hit) {
        setWordLookup({
          ...base,
          status: "ready",
          meaning: meaningFromDeckWord(hit),
          error: null,
          fromDeck: hit.deckTitle,
          addState: "exists",
        });
        return;
      }

      // 2) この画面で一度調べた語はキャッシュから
      const cached = lookupCacheRef.current.get(word);
      if (cached) {
        setWordLookup({
          ...base,
          status: "ready",
          meaning: cached,
          error: null,
          fromDeck: null,
        });
        return;
      }

      if (providers.length === 0) {
        setWordLookup({
          ...base,
          status: "error",
          meaning: null,
          error:
            "語の意味を調べるには LLM の設定が必要です（設定画面で接続テストを成功させてください）。既存デッキにある語はそのまま引けます。",
          fromDeck: null,
        });
        return;
      }

      setWordLookup({
        ...base,
        status: "loading",
        meaning: null,
        error: null,
        fromDeck: null,
      });

      const controller = new AbortController();
      lookupControllerRef.current = controller;
      void lookupWordWithLlm({
        providers,
        word,
        sentence: msg.content,
        signal: controller.signal,
      })
        .then((meaning) => {
          lookupCacheRef.current.set(word, meaning);
          setWordLookup((cur) =>
            cur && cur.msgId === msg.id && cur.word === word
              ? { ...cur, status: "ready", meaning, error: null }
              : cur,
          );
        })
        .catch((e: unknown) => {
          if (e instanceof Error && e.name === "AbortError") return;
          setWordLookup((cur) =>
            cur && cur.msgId === msg.id && cur.word === word
              ? {
                  ...cur,
                  status: "error",
                  error:
                    e instanceof WordLookupError
                      ? e.message
                      : friendlyLlmError(
                          e instanceof Error ? e.message : String(e),
                        ),
                  errorDetails:
                    e instanceof WordLookupError ? (e.details ?? null) : null,
                }
              : cur,
          );
        })
        .finally(() => {
          if (lookupControllerRef.current === controller) {
            lookupControllerRef.current = null;
          }
        });
    },
    [wordLookup, state.decks, providers, closeWordLookup],
  );

  /** パネルで引いた語をそのまま「会話から抽出」デッキへ入れる */
  const handleAddLookupWord = useCallback(async () => {
    if (!wordLookup || wordLookup.status !== "ready" || !wordLookup.meaning) {
      return;
    }
    const meaning = wordLookup.meaning;
    const item: ExtractedContent = {
      type: "vocabulary",
      sourceMessageId: wordLookup.msgId,
      sourceText: wordLookup.sentence.slice(0, 300),
      term: meaning.term,
      ...(meaning.reading ? { reading: meaning.reading } : {}),
      meaning: meaning.meaning,
      example: meaning.example,
      ...(meaning.exampleJa ? { exampleJa: meaning.exampleJa } : {}),
      ...(meaning.partOfSpeech ? { partOfSpeech: meaning.partOfSpeech } : {}),
    };
    try {
      const now = new Date().toISOString();
      const existing = existingConversationDeck;
      const candidate = existing
        ? mergeIntoConversationDeck(existing, [item], {
            now,
            level: deckLevel,
          }).deck
        : buildConversationDeck([item], { now, level: deckLevel });
      // LLM 由来の語もデッキと同じ検証を通す
      const parsed = deckSchema.safeParse(candidate);
      if (!parsed.success) {
        setWordLookup((cur) =>
          cur
            ? { ...cur, addError: "デッキの保存データを検証できませんでした。" }
            : cur,
        );
        return;
      }
      const alreadyThere =
        existing?.lessons[0]?.words.some(
          (w) => normalizeTermKey(w.term) === normalizeTermKey(item.term),
        ) ?? false;
      // Issue #344: 追加した語の wordId を覚えておき、「デッキを見る」でその語まで移動する
      const addedWordId =
        parsed.data.lessons[0]?.words.find(
          (w) => normalizeTermKey(w.term) === normalizeTermKey(item.term),
        )?.wordId ?? null;
      const updatedDecks = existing
        ? state.decks.map((d) =>
            d.deckId === parsed.data.deckId ? parsed.data : d,
          )
        : [...state.decks, parsed.data];
      await storage.saveUserDeck({
        deckId: parsed.data.deckId,
        deck: parsed.data,
        sourceTurns: messages.length,
        createdAt: now,
        updatedAt: now,
      });
      dispatch({ type: "setDecks", decks: updatedDecks });
      setWordLookup((cur) =>
        cur
          ? {
              ...cur,
              addState: alreadyThere ? "exists" : "saved",
              // Issue #344: 追加先をパネルに出す（初回追加で「どこへ入ったか」不明だった）
              addDeckTitle: parsed.data.title,
              addDeckId: parsed.data.deckId,
              addWordId: addedWordId,
              addError: null,
            }
          : cur,
      );
    } catch (e: unknown) {
      setWordLookup((cur) =>
        cur
          ? {
              ...cur,
              addError: e instanceof Error ? e.message : String(e),
            }
          : cur,
      );
    }
  }, [
    wordLookup,
    existingConversationDeck,
    deckLevel,
    state.decks,
    storage,
    dispatch,
    messages.length,
  ]);

  /**
   * Issue #245: 相手メッセージを語単位のボタンに分解する。
   * 記号・空白はそのまま素のテキストで残すので、連結すると元の文に戻る。
   * 引けない語（a / the / I など）はボタンにせずタブ移動を増やさない。
   */
  const renderLookupable = (msg: ChatMessage) =>
    tokenizeForLookup(msg.content).map((token, i) => {
      if (!token.word) {
        return <Fragment key={i}>{token.text}</Fragment>;
      }
      const word = token.word;
      const active = wordLookup?.msgId === msg.id && wordLookup.word === word;
      return (
        <button
          key={i}
          type="button"
          className={`${popoverStyles.wordButton} ${
            isHardWord(token.text) ? popoverStyles.hardWord : ""
          } ${active ? popoverStyles.wordActive : ""}`}
          data-testid={`lookup-word-${word}`}
          aria-label={`「${token.text}」の意味を調べる`}
          aria-expanded={active}
          onClick={() => handleLookupWord(msg, word, token.text)}
        >
          {token.text}
        </button>
      );
    });

  return (
    <div className={`container ${styles.root}`}>
      {/* Header */}
      <div className={`nav-header ${styles.navHeader}`}>
        <h2 className={styles.title}>英会話</h2>
        <div className={styles.headerActions}>
          {/* Issue #148: 直近3セッションを日付で選べる（一覧 UI は最小限） */}
          <button
            className={`ghost ${styles.clearButton}`}
            onClick={toggleSessionPicker}
            data-testid="open-session-picker"
            aria-expanded={sessionPickerOpen}
          >
            🕘 過去のセッション
          </button>
          <button
            className={`ghost ${styles.clearButton}`}
            onClick={handleClear}
            disabled={messages.length === 0}
          >
            クリア
          </button>
          <button
            className="ghost"
            onClick={() => dispatch({ type: "go", screen: { name: "home" } })}
          >
            戻る
          </button>
        </div>
      </div>

      {/* Config warning (issue #73: direct link to settings) */}
      {configError && (
        <div className={`card ${styles.configWarning}`}>
          <span>{configError}</span>
          <button
            className={`ghost ${styles.settingsLink}`}
            onClick={() =>
              dispatch({ type: "go", screen: { name: "settings" } })
            }
          >
            設定を開く
          </button>
        </div>
      )}

      {/* Issue #138: 復元したことを黙ってやらない（何が残っているか分かるように） */}
      {restoreNotice && (
        <div className={`card ${styles.restoreNotice}`} role="status">
          <span>{restoreNotice}</span>
          <button className="ghost" onClick={() => setRestoreNotice(null)}>
            閉じる
          </button>
        </div>
      )}

      {/* Issue #148: 過去のセッション（日付つきで選ぶと読み込む） */}
      {sessionPickerOpen && (
        <div
          className={`card ${styles.sessionPicker}`}
          data-testid="session-picker"
        >
          <div className={styles.sessionPickerHeader}>
            <strong>過去のセッション</strong>
            <button className="ghost" onClick={closeSessionPicker}>
              閉じる
            </button>
          </div>
          <p className={styles.sessionPickerNote}>
            直近{MAX_CONVERSATION_SESSIONS}
            セッションまで、この端末に保存しています。選ぶとその会話から続けられます。
          </p>
          {sessions.length === 0 ? (
            <p className={styles.sessionPickerEmpty}>
              保存されたセッションはまだありません。
            </p>
          ) : (
            <ul className={styles.sessionList}>
              {sessions.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`ghost ${styles.sessionItem} ${
                      s.id === sessionId ? styles.sessionItemCurrent : ""
                    }`}
                    data-testid={`session-item-${s.id}`}
                    aria-current={s.id === sessionId}
                    onClick={() => void handleSelectSession(s.id)}
                  >
                    <span className={styles.sessionDate}>
                      {formatSessionDate(s.updatedAt)}
                    </span>
                    {/* Issue #248: 話題ごとにセッションが分かれるので、一覧でも
                        「先週の旅行の回」を選べるように話題を出す。 */}
                    {(() => {
                      const t = topicFromId(s.topicId);
                      return t ? (
                        <span
                          className={styles.sessionTopic}
                          data-testid={`session-topic-${s.id}`}
                        >
                          {t.emoji} {t.label}
                        </span>
                      ) : null;
                    })()}
                    <span className={styles.sessionTurns}>{s.turns}往復</span>
                    <span className={styles.sessionPreview}>
                      {s.preview || "(無題)"}
                    </span>
                    {s.id === sessionId && (
                      <span className={styles.sessionCurrentBadge}>表示中</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Messages */}
      <div className={styles.messagesArea}>
        {messages.length === 0 && !streamingContent && (
          <div className={`card ${styles.emptyState}`}>
            {/* Issue #175: 未設定なのに「英語でメッセージを送って会話を始めましょう！」と
                誘い、操作要素は全部止まっていた。設定が済むまでは誘い文句を出さず、
                「まず設定」を主役にする（設定完了後の案内は従来どおり）。 */}
            {needsConfig ? (
              <p className={styles.emptyHint}>
                会話を始めるには、まず上の警告の「設定を開く」からエンドポイントを設定してください。設定が済むと、ここから会話を始められます。
              </p>
            ) : (
              <>
                <p>英語でメッセージを送って会話を始めましょう！</p>
                <p className={styles.emptyHint}>
                  例: "Hi! How are you?", "What did you do today?"
                </p>
              </>
            )}
            {/* Issue #147: 話題の入口が無いと毎回ネタを自分で振ることになる。
                押すと相手役＋進め方を決めた状態で相手から話を振ってもらう。 */}
            <div className={styles.topicPicker}>
              {/* Issue #175: 未設定ではチップが disabled で使えないので、話題の
                  問いかけは出さない（警告の重複を避ける）。設定後は従来どおり。 */}
              {!needsConfig && (
                <p className={styles.topicIntro}>今日は何を話す？</p>
              )}
              <div className={styles.topicButtons}>
                {CONVERSATION_TOPICS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`topic-preset-${t.id}`}
                    aria-pressed={topic?.id === t.id}
                    className={`ghost ${styles.topicButton} ${
                      topic?.id === t.id ? styles.topicButtonActive : ""
                    }`}
                    // Issue #173: 未設定のときはチップが有効に見えるのに押しても
                    // 何も起きなかった（入力欄・送信は disabled で理由も出ている）。
                    // 同じ画面で「無効なもの」と「有効に見えて無反応なもの」が
                    // 混在しないよう、未設定ならチップも disabled にする。
                    disabled={topicsDisabled}
                    title={
                      topicsDisabled
                        ? "先に設定（APIエンドポイント）が必要です"
                        : undefined
                    }
                    onClick={() => startTopic(t)}
                  >
                    <span className={styles.topicEmoji}>{t.emoji}</span>
                    {t.label}
                  </button>
                ))}
              </div>
              {/* Issue #175: 警告文の重複を解消。未設定時の理由は上の警告カードに
                  一本化し、ここでは通常時の使い方だけを示す。 */}
              {!needsConfig && (
                <p className={styles.topicNote}>
                  選ぶと相手から話を振ります。自分で始めたいときは下の入力欄へどうぞ。
                </p>
              )}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={
              "chat-bubble-wrap" +
              (msg.kind === "note" ? ` ${styles.noteRow}` : "") +
              (msg.role === "user" ? " user" : "") +
              (speakingId === msg.id ? ` ${styles.speakingRow}` : "")
            }
          >
            {/* Issue #85: NPC mouth flaps while the bubble is read aloud */}
            {msg.role === "assistant" && speakingId === msg.id && (
              <TalkSprite />
            )}
            <div className={styles.bubbleColumn}>
              <div
                className={`card ${styles.bubble} ${
                  msg.role === "assistant" ? styles.bubbleNpc : ""
                } ${msg.role === "user" ? styles.bubbleUser : ""} ${
                  speakingId === msg.id ? styles.speaking : ""
                } ${msg.kind === "error" ? styles.bubbleError : ""} ${
                  msg.kind === "note" ? styles.bubbleNote : ""
                }`}
              >
                {/* Issue #245: 相手の言葉はタップで意味を引ける。
                    Issue #283: 自分の発言も同じように引ける（打ち間違いや語の
                    使い方を自分で確かめたい、というペルソナ要望）。
                    エラー通知・話題注記は会話ではないので対象外。 */}
                {msg.kind !== "error" && msg.kind !== "note"
                  ? renderLookupable(msg)
                  : msg.content}
                {/* Issue #351: 全発言の下に「🔇 読み上げ」の文字ラベルが並び、
                    ログが会話に見えなかった。吹き出し内の小さなスピーカー
                    アイコンに畳み、意味は aria-label / title で伝える。 */}
                {msg.kind !== "error" && (
                  <button
                    className={`ghost ${styles.speakButton}`}
                    data-testid="speak-button"
                    aria-label="読み上げ"
                    onClick={() => speakById(msg.id, msg.content)}
                    title={
                      speechAvail === "ready"
                        ? "音声再生"
                        : "このブラウザは音声未対応（TTSボイス0個）"
                    }
                  >
                    {speechAvail === "ready" ? "🔊" : "🔇"}
                  </button>
                )}
                {/* Issue #122: raw diagnostics tucked behind a disclosure */}
                {msg.kind === "error" && msg.details && (
                  <details className={styles.errorDetails}>
                    <summary>詳しく（技術情報）</summary>
                    <pre className={styles.errorDetailsText}>{msg.details}</pre>
                  </details>
                )}
              </div>
              {/* Issue #313: 再読み込み後も「これは届いていない発言」と分かる印を残す。 */}
              {msg.failed && (
                <span
                  className={styles.failedBadge}
                  data-testid="conversation-failed-badge"
                >
                  ⚠ 送信失敗（往復数には入りません）
                </span>
              )}
              {wordLookup?.msgId === msg.id && (
                <WordPopover
                  term={wordLookup.display || wordLookup.word}
                  status={wordLookup.status}
                  meaning={wordLookup.meaning}
                  error={wordLookup.error}
                  errorDetails={wordLookup.errorDetails}
                  fromDeck={wordLookup.fromDeck}
                  canSpeak={speechAvail === "ready"}
                  addState={wordLookup.addState}
                  addDeckTitle={wordLookup.addDeckTitle}
                  addError={wordLookup.addError}
                  onOpenDeck={
                    wordLookup.addDeckId
                      ? () => {
                          const deckId = wordLookup.addDeckId;
                          if (!deckId) return;
                          closeWordLookup();
                          dispatch({
                            type: "go",
                            screen: {
                              name: "deckHome",
                              deckId,
                              // Issue #344: 追加した語のカードまで移動する
                              ...(wordLookup.addWordId
                                ? { focusWordId: wordLookup.addWordId }
                                : {}),
                            },
                          });
                        }
                      : undefined
                  }
                  onSpeak={() => {
                    speak(
                      wordLookup.meaning?.term || wordLookup.word,
                      () => {},
                    );
                  }}
                  onAdd={() => void handleAddLookupWord()}
                  onClose={closeWordLookup}
                />
              )}
              {/* Issue #111: error cards are not conversation — no TTS.
                  Issue #283: 自分の発言も読み返せるようにする（発音の自己チェック）。
                  Issue #351: ボタンは吹き出しの中へ移した（下に文字ラベルを並べない）。 */}
              {speakingId === msg.id && (
                <span className={styles.speakingBadge} aria-live="polite">
                  ♪ 読み上げ中
                </span>
              )}
            </div>
          </div>
        ))}

        {/* Streaming indicator */}
        {streamingContent && (
          <div className="chat-bubble-wrap">
            <div className={`card ${styles.bubble}`}>
              {streamingContent}
              <span className={`cursor-blink ${styles.cursorBlink}`}>▍</span>
            </div>
          </div>
        )}

        {/* Loading dots when no streaming content yet */}
        {loading && !streamingContent && (
          <div className="chat-bubble-wrap">
            <div className={`card ${styles.loadingBubble}`}>
              <span className="loading-dots">考え中...</span>
              {/* Issue #122: users could not tell how long to wait */}
              <span className={styles.loadingHint} role="status">
                {`応答に数秒かかることがあります（${Math.round(
                  DEFAULT_LLM_TIMEOUT_MS / 1000,
                )}秒前後でタイムアウト）`}
              </span>
            </div>
          </div>
        )}

        {/* Issue #73: after a send failure, offer 再送 without retyping */}
        {failedSendText && !loading && (
          <div className={styles.retryBar}>
            <button
              className={`primary ${styles.retryButton}`}
              onClick={() =>
                sendMessage(failedSendText, undefined, undefined, failedSendIds)
              }
            >
              再送
            </button>
            <span className={styles.retryHint}>
              「{failedSendText}」を再送信
            </span>
            <button
              className={`ghost ${styles.retrySettingsButton}`}
              onClick={() =>
                dispatch({ type: "go", screen: { name: "settings" } })
              }
            >
              設定を確認
            </button>
          </div>
        )}

        {/* Issue #19: 会話終了後に抽出 → 承認した項目だけユーザーデッキへ */}
        {!loading && messages.filter((m) => m.role === "user").length >= 2 && (
          <div className={styles.extractBar}>
            <button
              className={`ghost ${styles.extractButton}`}
              onClick={handleExtract}
              disabled={extracting || providers.length === 0}
            >
              {extracting ? "抽出中..." : "🔍 この会話から学ぶ"}
            </button>
            {savedMessage && (
              <span className={styles.savedHint}>{savedMessage}</span>
            )}
            {/* Issue #141: 追加した直後にそのまま学習へ。以前はここから
                デッキ一覧を探し直す4タップが必要だった。
                Issue #186: 4語未満はクイズが作れないのでカードへ送る
                （以前は「今すぐ学習」→「クイズがありません」の行き止まり）。 */}
            {savedDeck &&
              (savedDeck.wordCount >= MIN_QUIZ_WORDS ? (
                <button
                  className="primary"
                  data-testid="conversation-study-now"
                  onClick={() =>
                    dispatch({
                      type: "go",
                      screen: {
                        name: "quiz",
                        deckId: savedDeck.deckId,
                        lessonId: savedDeck.lessonId,
                      },
                    })
                  }
                >
                  この {savedDeck.count} 語を今すぐ学習
                </button>
              ) : (
                <button
                  className="primary"
                  data-testid="conversation-study-now"
                  onClick={() =>
                    dispatch({
                      type: "go",
                      screen: {
                        name: "flash",
                        deckId: savedDeck.deckId,
                        lessonId: savedDeck.lessonId,
                      },
                    })
                  }
                >
                  この {savedDeck.count} 語をカードで見る
                </button>
              ))}
            {savedDeck && savedDeck.wordCount < MIN_QUIZ_WORDS && (
              <span className={styles.savedHint}>
                クイズは4語から。まずカードで確認できます。
              </span>
            )}
          </div>
        )}

        {extractError && (
          <div
            ref={extractPanelRef}
            className={`card ${styles.configWarning}`}
            data-testid="conversation-extract-error"
          >
            <span>⚠ {extractError}</span>
            {/* Issue #188: 生のスキーマパスは開発者向け。送信失敗カードと同じく
                「詳しく（技術情報）」の折りたたみに隠す。 */}
            {extractErrorDetails && (
              <details className={styles.errorDetails}>
                <summary>詳しく（技術情報）</summary>
                <pre className={styles.errorDetailsText}>
                  {extractErrorDetails}
                </pre>
              </details>
            )}
            <div className={styles.extractErrorActions}>
              {/* Issue #133: 失敗の文言が「もう一度試行してください」なのに
                  戻るしか無かった。その場で再試行できるようにする。 */}
              <button
                className="primary"
                onClick={() => void handleExtract()}
                disabled={extracting}
              >
                {extracting ? "抽出中..." : "再試行"}
              </button>
              {/* Issue #188: 応答形式違いなら「別のモデル」へ行ける導線が要る。 */}
              <button
                className="ghost"
                onClick={() =>
                  dispatch({ type: "go", screen: { name: "settings" } })
                }
              >
                設定を開く
              </button>
            </div>
          </div>
        )}

        {extracted && !extracting && (
          <div
            ref={extractPanelRef}
            className={`card ${styles.extractPanel}`}
            aria-live="polite"
            data-testid="conversation-extract-panel"
          >
            <h3 className={styles.extractTitle}>
              {extracted.length} 件の学習項目を見つけました —
              追加する項目にチェックしてください
            </h3>
            <ul className={styles.extractList}>
              {extracted.map((item, i) => (
                <li key={`${item.term}-${i}`} className={styles.extractItem}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked.has(i)}
                      onChange={() => toggleItem(i)}
                    />
                    <span className={styles.extractType}>
                      {TYPE_LABELS[item.type]}
                    </span>
                    <span className={styles.extractTerm}>{item.term}</span>
                    {/* Issue #187: 品詞と読みが無いと、残す語を選ぶときに
                        何を覚えることになるのか判断できない。 */}
                    {item.reading && (
                      <span className={styles.extractReading}>
                        {item.reading}
                      </span>
                    )}
                    {partOfSpeechLabel(item.partOfSpeech) && (
                      <span className={styles.extractPos}>
                        {partOfSpeechLabel(item.partOfSpeech)}
                      </span>
                    )}
                    <span className={styles.extractMeaning}>
                      {item.meaning}
                    </span>
                  </label>
                  {/* Issue #233: どの発言から拾った項目なのか分からないと、
                      LLM が別の文を拾っていても気づけないまま暗記することになる。
                      元の発言を引用ブロックで出し、会話に無い語なら警告する。 */}
                  {/* Issue #324: 見出し語と元の発言が同一の文なら引用を1回に畳む
                      （同じ英文が3回並ぶのを解消）。 */}
                  {item.sourceText &&
                    normalizeTermKey(item.sourceText) !==
                      normalizeTermKey(item.term) && (
                      <p className={styles.extractSource}>
                        <span className={styles.extractSourceLabel}>
                          元の発言
                        </span>
                        「{item.sourceText}」
                        {needsSourceWarning(item) && (
                          <span
                            className={styles.extractSourceWarn}
                            role="status"
                          >
                            ⚠ この文には「{item.term}
                            」もその活用形も見つかりません
                            （既定では追加しません）
                          </span>
                        )}
                      </p>
                    )}
                  {/* Issue #324: 訂正文は語単位の差分で出す（追加=下線、削除=取り消し線）。
                      元の文と1文字も変わらない「空振りの訂正」は ✓ で通さず、
                      その旨を出して既定 OFF にする。 */}
                  {item.type === "grammar-correction" &&
                  item.correctedVersion ? (
                    isFutileCorrection(item) ? (
                      <p
                        className={`${styles.extractExample} ${styles.extractFutile}`}
                        role="status"
                        data-testid="conversation-extract-futile"
                      >
                        訂正内容を取得できませんでした（元の文と同じため差分がありません）
                      </p>
                    ) : (
                      <p
                        className={styles.extractExample}
                        data-testid="conversation-extract-diff"
                      >
                        {diffWords(
                          item.sourceText.trim() || item.term,
                          item.correctedVersion,
                        ).map((seg, si) => {
                          const text = (
                            <Fragment key={si}>
                              {si > 0 ? " " : null}
                              {seg.text}
                            </Fragment>
                          );
                          if (seg.kind === "same") return text;
                          return (
                            <span
                              key={si}
                              className={
                                seg.kind === "add"
                                  ? styles.diffAdd
                                  : styles.diffRemove
                              }
                            >
                              {si > 0 ? " " : null}
                              {seg.text}
                            </span>
                          );
                        })}
                      </p>
                    )
                  ) : (
                    item.example && (
                      <p className={styles.extractExample}>{item.example}</p>
                    )
                  )}
                  {item.explanation && (
                    <p className={styles.extractNote}>{item.explanation}</p>
                  )}
                </li>
              ))}
            </ul>
            <div className={styles.extractActions}>
              {/* Issue #151: レベルは intermediate 固定だった。追加時に選ばせる。 */}
              <label className={styles.levelPicker}>
                デッキのレベル
                <select
                  value={deckLevel}
                  onChange={(e) =>
                    setSelectedLevel(e.target.value as Deck["level"])
                  }
                >
                  {LEVEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={`primary ${styles.saveAllButton}`}
                onClick={handleSaveExtracted}
                disabled={checked.size === 0}
              >
                チェックした {checked.size} 件をデッキに追加
              </button>
              <button
                className="ghost"
                onClick={() => {
                  setExtracted(null);
                  setExtractError(null);
                  setSelectedLevel(null);
                }}
              >
                却下
              </button>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Issue #147: 会話中の話題スイッチ。「海外雑談 → 仕事英語」のように
          進めたい方向を自分で選べるようにする（ペルソナのゴール）。 */}
      {messages.length > 0 && (
        <div className={styles.topicBar}>
          <span className={styles.topicBarLabel}>
            {topic ? `話題: ${topic.emoji} ${topic.label}` : "話題: フリー"}
          </span>
          <div className={styles.topicButtons}>
            {CONVERSATION_TOPICS.map((t) => (
              <button
                key={t.id}
                type="button"
                data-testid={`topic-switch-${t.id}`}
                aria-pressed={topic?.id === t.id}
                className={`ghost ${styles.topicChip} ${
                  topic?.id === t.id ? styles.topicChipActive : ""
                }`}
                disabled={loading || topicsDisabled}
                title={
                  topicsDisabled
                    ? "先に設定（APIエンドポイント）が必要です"
                    : undefined
                }
                onClick={() => startTopic(t)}
              >
                {t.emoji} {t.label}
              </button>
            ))}
          </div>
          {topicsDisabled && (
            <span className={styles.topicDisabledHint} role="status">
              ⚠
              先に設定（APIエンドポイント）が必要です。選んだ話題は設定後から使えます。
            </span>
          )}
        </div>
      )}

      {/* Issue #234: 詰まったときの逃げ道。出しっぱなしにすると答えを見て
          しまうので、💡 を押したときだけ候補を出す。押すと入力欄に入るだけ。 */}
      <div className={styles.hintBar}>
        <button
          type="button"
          className={`ghost ${styles.hintButton}`}
          data-testid="conversation-hint"
          onClick={handleHint}
          disabled={hintsLoading || providers.length === 0 || needsConfig}
          title={
            needsConfig
              ? "設定画面でAPIエンドポイントを指定してください"
              : "直近の相手の発言への返し方を3つ提案します"
          }
        >
          {hintsLoading ? "考え中..." : "💡 ヒント"}
        </button>
        {hintError && (
          <span className={styles.hintError} role="status">
            {hintError}
            {/* Issue #240: 原因を隠さない。生の返答は技術情報として折りたたむ */}
            {hintErrorDetails && (
              <details className={styles.hintErrorDetails}>
                <summary>詳しく</summary>
                <pre className={styles.hintErrorRaw}>{hintErrorDetails}</pre>
              </details>
            )}
          </span>
        )}
        {hints.length > 0 && (
          <div className={styles.hintChips}>
            {hints.map((h, i) => (
              <button
                key={`${i}-${h}`}
                type="button"
                className={styles.hintChip}
                onClick={() => useHint(h)}
                title="クリックで入力欄に入力"
              >
                <span className={styles.hintChipArrow} aria-hidden="true">
                  ↵
                </span>
                {h}
              </button>
            ))}
            <button
              type="button"
              className={`ghost ${styles.hintClose}`}
              aria-label="ヒントを閉じる"
              onClick={() => setHints([])}
            >
              ✕ 閉じる
            </button>
          </div>
        )}
      </div>

      {/* Issue #343: 日本語のまま送ろうとしたときの歯止め。送信は止めたまま
          「英語で言い直す」か「このまま送る」を本人に選ばせる。 */}
      {japaneseDraft && (
        <div
          className={styles.japaneseWarning}
          role="status"
          data-testid="japanese-warning"
        >
          <span className={styles.japaneseWarningText}>
            日本語が入っています。英語で送る？
            言い方が分からなければヒントを使えます。
          </span>
          <button
            type="button"
            className={styles.hintChip}
            onClick={() => {
              setInput(
                "I'm not sure how to answer that. Can you say it another way?",
              );
              setJapaneseDraft(null);
              inputRef.current?.focus();
            }}
            title="自分の文の英訳ではなく、話を降りたいときの定型文です（クリックで入力欄に入力）"
          >
            <span className={styles.hintChipArrow} aria-hidden="true">
              ↵
            </span>
            うまく言えないときの定型文: I'm not sure how to answer that.
          </button>
          <div className={styles.japaneseWarningActions}>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setJapaneseDraft(null);
                void handleHint();
              }}
              disabled={hintsLoading || providers.length === 0 || needsConfig}
            >
              💡 ヒントを見る
            </button>
            <button
              type="button"
              className="ghost"
              onClick={sendJapaneseAnyway}
            >
              このまま送る
            </button>
          </div>
        </div>
      )}

      {/* Input */}
      <div className={styles.inputBar}>
        {/* Issue #169: Shift+Enter 改行がショートカット一覧に載っていたのに
            1行 <input> で効かなかった。複数行入力できる textarea にする。
            Enter 単体は送信、Shift+Enter は改行（handleKeyDown 側で分岐）。 */}
        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (japaneseDraft) setJapaneseDraft(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            !configLoaded
              ? "設定を確認しています…"
              : needsConfig
                ? "（設定を済ませると英語で入力できます）"
                : "英語でメッセージを入力..."
          }
          // Issue #372: disabled の textarea はフォーカスを受け取れず、
          // activeElement が BODY に残るため、打ち始めた文字がグローバル
          // ショートカット（h → ホーム / ? → 一覧）として発火して画面が飛んでいた。
          // readOnly ならフォーカスを受けて打鍵を飲み込む（isEditableTarget が
          // TEXTAREA を除外する）ので、何も入力できないまま画面遷移もしない。
          readOnly={!configLoaded || providers.length === 0 || needsConfig}
          aria-disabled={!configLoaded || providers.length === 0 || needsConfig}
          aria-busy={!configLoaded}
          title={
            !configLoaded
              ? "設定を読み込んでいます…"
              : providers.length === 0 || needsConfig
                ? "設定画面でAPIエンドポイントを指定すると入力できます"
                : undefined
          }
          className={`${styles.chatInput}${
            !configLoaded || providers.length === 0 || needsConfig
              ? ` ${styles.chatInputLocked}`
              : ""
          }`}
        />
        {loading ? (
          <button className={styles.sendButton} onClick={handleStop}>
            停止
          </button>
        ) : (
          <button
            className={`primary ${styles.sendButton}`}
            onClick={() => submitMessage()}
            disabled={!input.trim() || providers.length === 0 || needsConfig}
            title={
              needsConfig
                ? "設定画面でAPIエンドポイントを指定してください"
                : undefined
            }
          >
            送信
          </button>
        )}
      </div>

      {/* Issue #150: 削除確認はアプリ内モーダル（標準 confirm をやめた） */}
      {confirmingClear && (
        <ConfirmDialog
          title="会話履歴を削除しますか？"
          confirmLabel="削除する"
          onConfirm={handleClearConfirmed}
          onCancel={() => setConfirmingClear(false)}
        >
          <p>
            表示中の会話履歴（{userTurns}
            往復）を削除します。他のセッションと、抽出済みの語はデッキに残ります。
          </p>
          <p>この操作は元に戻せません。</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
