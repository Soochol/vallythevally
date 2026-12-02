import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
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

export interface RowPreviewStore {
  get(): string | null;
  set(key: string | null): void;
  subscribe(key: string, listener: () => void): () => void;
  subscribeAny(listener: () => void): () => void;
}

export function createRowPreviewStore(): RowPreviewStore {
  let current: string | null = null;
  const listeners = new Map<string, Set<() => void>>();
  const anyListeners = new Set<() => void>();
  const notifyKey = (key: string) => {
    const bucket = listeners.get(key);
    if (bucket) for (const listener of bucket) listener();
  };
  const notifyAll = () => {
    for (const bucket of listeners.values()) for (const listener of bucket) listener();
  };
  return {
    get: () => current,
    set: (next) => {
      if (next === current) return;
      const previous = current;
      current = next;
      if (previous === null || next === null) notifyAll();
      else {
        notifyKey(previous);
        notifyKey(next);
      }
      for (const listener of anyListeners) listener();
    },
    subscribe: (key, listener) => {
      let bucket = listeners.get(key);
      if (!bucket) {
        bucket = new Set();
        listeners.set(key, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) listeners.delete(key);
      };
    },
    subscribeAny: (listener) => {
      anyListeners.add(listener);
      return () => {
        anyListeners.delete(listener);
      };
    },
  };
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
