import { type RefObject, useEffect, useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { activeListWindow, registerListWindow } from "../../stores/activeWindow";
import { useAccountStore } from "../../stores/account";
import type { EditableLayout } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { useWizardStore, wizardVisible } from "../setup-wizard/wizardOpen";

export const LIST_REPEAT_COMMIT_MS = 150;

export type ListKeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented" | "repeat" | "target" | "preventDefault"
>;

export interface ListKeyNavResolution<T> {
  readonly hasRows: boolean;
  readonly next: T | null;
  readonly repeatable: boolean;
}

export interface UseListKeyNavOptions<T, A> {
  enabled: boolean;
  sender: WindowId | null;
  scroller: RefObject<HTMLElement | null>;
  resetKey?: string;
  parseEvent(event: KeyboardEvent): A | null;
  resolve(action: A): ListKeyNavResolution<T>;
  onPreview(target: T): void;
  onCommit(target: T, fromRepeat: boolean): void;
  onCancelPreview(): void;
}

export function isUnlinkedSender(layout: EditableLayout, sender: WindowId | null): boolean {
  return sender !== null && layout.windows.find((w) => w.id === sender)?.link === null;
}

export function isListKeyBlocked(event: ListKeyEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return true;
  if (wizardVisible(useAccountStore.getState().status, useWizardStore.getState().open)) return true;
  if (useSelectionStore.getState().dialog !== null || ownsChartKeyboard(event) || isTypingTarget(event.target)) return true;
  return event.target instanceof Element && event.target.closest("[role=dialog], [role=alertdialog], [role=menu]") !== null;
}

export function revealElementInScroller(scroller: HTMLElement, element: HTMLElement, topInset = 0): void {
  const room = scroller.getBoundingClientRect();
  const at = element.getBoundingClientRect();
  const topBound = room.top + topInset;
  if (at.bottom > room.bottom) scroller.scrollTop += at.bottom - room.bottom;
  else if (at.top < topBound) scroller.scrollTop -= topBound - at.top;
}

export function useListKeyNav<T, A>({
  enabled,
  sender,
  scroller,
  resetKey,
  parseEvent,
  resolve,
  onPreview,
  onCommit,
  onCancelPreview,
}: UseListKeyNavOptions<T, A>): void {
  const latest = useRef({ parseEvent, resolve, onPreview, onCommit, onCancelPreview });
  latest.current = { parseEvent, resolve, onPreview, onCommit, onCancelPreview };

  useEffect(() => {
    if (!enabled || sender === null) return;
    const unregister = registerListWindow(sender);
    let pending: T | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const commitPending = () => {
      if (pending === null) return;
      const target = pending;
      pending = null;
      clearTimer();
      latest.current.onCommit(target, true);
    };

    const cancelPending = () => {
      if (pending === null && timer === null) return;
      pending = null;
      clearTimer();
      latest.current.onCancelPreview();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeListWindow() !== sender) return;
      if (scroller.current?.closest("[inert]") != null) return;
      const action = latest.current.parseEvent(event);
      if (action === null) return;
      const result = latest.current.resolve(action);
      if (result.hasRows) event.preventDefault();
      if (result.next === null) return;
      if (event.repeat && result.repeatable) {
        pending = result.next;
        latest.current.onPreview(result.next);
        clearTimer();
        timer = setTimeout(commitPending, LIST_REPEAT_COMMIT_MS);
        return;
      }
      pending = null;
      clearTimer();
      latest.current.onCommit(result.next, false);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      commitPending();
    };

    const onPointerDown = () => cancelPending();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", commitPending);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      unregister();
      cancelPending();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", commitPending);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [enabled, sender, scroller, resetKey]);
}
