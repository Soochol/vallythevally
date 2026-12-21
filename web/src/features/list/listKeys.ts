import { type RefObject, useEffect, useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { activeListWindow, registerListWindow } from "../../stores/activeWindow";
import { useAccountStore } from "../../stores/account";
import type { EditableLayout } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { hasBlockingLayer, ownsChartKeyboard } from "../../ui/topLayer";
import { useWizardStore, wizardVisible } from "../../stores/setupWizardOpen";

export const LIST_REPEAT_COMMIT_MS = 150;

export type ListKeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented" | "repeat" | "target" | "preventDefault"
>;

export type ListRowAction = "up" | "down" | "home" | "end";

const LIST_ROW_ACTIONS: Readonly<Record<string, ListRowAction>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
};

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

export function listRowAction(event: ListKeyEvent): ListRowAction | null {
  const action = LIST_ROW_ACTIONS[event.key];
  if (action === undefined || isListKeyBlocked(event)) return null;
  return action;
}

const MODAL_OR_MENU_SELECTOR = '[role="menu"], [role="alertdialog"], [role="dialog"][aria-modal="true"]';
const ACTIVE_OVERLAY_SELECTOR = "[popover]:popover-open, [role=dialog], [role=alertdialog], [role=menu]";
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta"]);

function hasBlockingOverlayForCommit(): boolean {
  if (wizardVisible(useAccountStore.getState().status, useWizardStore.getState().open)) return true;
  if (useSelectionStore.getState().dialog !== null || hasBlockingLayer()) return true;
  if (document.activeElement instanceof Element && document.activeElement.closest(ACTIVE_OVERLAY_SELECTOR) !== null) return true;
  return document.querySelector(MODAL_OR_MENU_SELECTOR) !== null;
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
  const cancelRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled || sender === null) return;
    const unregister = registerListWindow(sender);
    let pending: T | null = null;
    let pendingKey: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const cancelPending = () => {
      if (pending === null && pendingKey === null && timer === null) return;
      pending = null;
      pendingKey = null;
      clearTimer();
      latest.current.onCancelPreview();
    };

    const commitPending = () => {
      if (pending === null) return;
      const canCommit =
        activeListWindow() === sender
        && scroller.current?.closest("[inert]") == null
        && !hasBlockingOverlayForCommit();
      if (!canCommit) {
        cancelPending();
        return;
      }
      const target = pending;
      pending = null;
      pendingKey = null;
      clearTimer();
      latest.current.onCommit(target, true);
    };

    cancelRef.current = cancelPending;

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeListWindow() !== sender || scroller.current?.closest("[inert]") != null) {
        cancelPending();
        return;
      }
      const action = latest.current.parseEvent(event);
      if (action === null) {
        if (pending !== null && !MODIFIER_KEYS.has(event.key)) cancelPending();
        return;
      }
      const result = latest.current.resolve(action);
      if (result.hasRows) event.preventDefault();
      if (result.next === null) return;
      if (event.repeat && result.repeatable) {
        pending = result.next;
        pendingKey = event.key;
        latest.current.onPreview(result.next);
        clearTimer();
        timer = setTimeout(commitPending, LIST_REPEAT_COMMIT_MS);
        return;
      }
      pending = null;
      pendingKey = null;
      clearTimer();
      latest.current.onCommit(result.next, false);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (pendingKey === null || event.key !== pendingKey) return;
      commitPending();
    };

    const onPointerDown = () => cancelPending();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", commitPending);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      cancelRef.current = () => {};
      unregister();
      cancelPending();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", commitPending);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [enabled, sender, scroller]);

  useEffect(() => {
    cancelRef.current();
  }, [resetKey]);
}
