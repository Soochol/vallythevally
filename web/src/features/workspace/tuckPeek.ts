import { create } from "zustand";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { hasOpenLayerFrom, isInLayerOpenedFrom } from "../../ui/topLayer";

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

const peekFrame = () => document.querySelector("[data-tucked-peek]");

function peekInUse(): boolean {
  const frame = peekFrame();
  if (!frame) return false;
  return hasOpenLayerFrom(frame) || (frame.contains(document.activeElement) && isTypingTarget(document.activeElement));
}

function staysWithPeek(target: Element): boolean {
  if (target.closest("[data-tucked-peek], [data-tucked-tag]")) return true;
  const frame = peekFrame();
  return frame !== null && isInLayerOpenedFrom(frame, target);
}

export function reachPeek(target: EventTarget | null): void {
  holdPeek();
  if (target instanceof Element && staysWithPeek(target)) return;
  pendingClose = window.setTimeout(() => {
    if (!peekInUse()) closePeek();
  }, PEEK_LINGER_MS);
}
