import { create } from "zustand";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";

export const TUCK_PEEK_PANEL_ID = "tucked-peek-panel";

const PEEK_LINGER_MS = 160;

export const useTuckPeek = create<{ window: WindowId | null; anchor: number }>(() => ({ window: null, anchor: 0 }));

let pendingClose: number | undefined;

export function holdPeek(): void {
  clearTimeout(pendingClose);
}

export function closePeek(): void {
  holdPeek();
  useTuckPeek.setState({ window: null });
}

export function openPeek(window: WindowId, anchor: number): void {
  holdPeek();
  useTuckPeek.setState({ window, anchor });
}

function peekInUse(): boolean {
  const frame = document.querySelector("[data-tucked-peek]");
  if (!frame) return false;
  return frame.querySelector("[aria-haspopup][aria-expanded=true]") !== null || (frame.contains(document.activeElement) && isTypingTarget(document.activeElement));
}

export function reachPeek(target: EventTarget | null): void {
  holdPeek();
  if (target instanceof Element && target.closest("[data-tucked-peek], [data-tucked-tag]")) return;
  pendingClose = window.setTimeout(() => {
    if (!peekInUse()) closePeek();
  }, PEEK_LINGER_MS);
}
