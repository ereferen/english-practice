import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

export type ShortcutHandler = (e: KeyboardEvent) => void;
export type ShortcutMap = Record<string, ShortcutHandler>;

let suppressed = 0;

/** Temporarily disable all window-level shortcuts (e.g. while a modal is open). */
export function setShortcutsSuppressed(on: boolean): void {
  suppressed = Math.max(0, suppressed + (on ? 1 : -1));
}

/** True when the event target is a place where typed text should win over shortcuts. */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A" ||
    t.isContentEditable
  );
}

/**
 * Issue #334: 答え合わせ後にフォーカスを移した「次へ」ボタン用のキー処理。
 *
 * `isEditableTarget` は BUTTON を除外するので、ボタンにフォーカスがある間は
 * window 側の ArrowRight（進む）/ Escape（中断）が握り潰される。フォーカス移動は
 * 残したいので、ボタン自身で同じキーを拾って明示的に流す。
 * Enter / Space はブラウザ標準のボタン操作に任せる。
 */
export function handleFeedbackButtonKeyDown(
  e: ReactKeyboardEvent<HTMLElement>,
  handlers: { onNext: () => void; onAbort: () => void },
): void {
  if (e.key === "ArrowRight") {
    e.preventDefault();
    handlers.onNext();
  } else if (e.key === "Escape") {
    e.preventDefault();
    handlers.onAbort();
  }
}

/**
 * Register window-level keyboard shortcuts.
 *
 * Skips events with modifier keys (Ctrl/Meta/Alt), IME composition, and
 * events whose target is an editable/form element so text input always wins.
 */
export function useKeyboardShortcuts(map: ShortcutMap): void {
  const mapRef = useRef<ShortcutMap>(map);
  mapRef.current = map;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (suppressed > 0) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.isComposing) return;
      if (isEditableTarget(e.target)) return;
      const handler = mapRef.current[e.key];
      if (handler) {
        e.preventDefault();
        handler(e);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
