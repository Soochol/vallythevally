import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Watchlist } from "../../api/generated/Watchlist";
import { symbolInfoQuery } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { rowKey, type WatchRowRef, watchSections } from "../../lib/watchlist";
import { activeWatchWindow, registerWatchWindow } from "../../stores/activeWindow";
import { useAccountStore } from "../../stores/account";
import { type EditableLayout, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { ownsChartKeyboard } from "../overlay/topLayer";
import { useWizardStore, wizardVisible } from "../setup-wizard/wizardOpen";

export const WATCH_REPEAT_COMMIT_MS = 150;

export type WatchKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented" | "repeat" | "target" | "preventDefault">;

export interface RowPreviewStore {
  get(): string | null;
  set(key: string | null): void;
  subscribe(key: string, listener: () => void): () => void;
  subscribeAny(listener: () => void): () => void;
}

export type ActiveWatchTarget =
  | { readonly kind: "none" }
  | { readonly kind: "row"; readonly key: string }
  | { readonly kind: "code"; readonly code: SymbolCode };

export interface ActiveRowStore {
  get(): ActiveWatchTarget;
  isActive(code: SymbolCode, key: string): boolean;
  set(target: ActiveWatchTarget): void;
  subscribe(code: SymbolCode, key: string, listener: () => void): () => void;
}

const sameActiveTarget = (a: ActiveWatchTarget, b: ActiveWatchTarget): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === "none") return true;
  if (a.kind === "row" && b.kind === "row") return a.key === b.key;
  if (a.kind === "code" && b.kind === "code") return a.code === b.code;
  return false;
};

export function createActiveRowStore(initial: ActiveWatchTarget = { kind: "none" }): ActiveRowStore {
  let current: ActiveWatchTarget = initial;
  const byKey = new Map<string, Set<() => void>>();
  const byCode = new Map<SymbolCode, Set<() => void>>();

  const addBucket = <K,>(map: Map<K, Set<() => void>>, id: K, listener: () => void) => {
    let bucket = map.get(id);
    if (!bucket) {
      bucket = new Set();
      map.set(id, bucket);
    }
    bucket.add(listener);
  };

  const removeBucket = <K,>(map: Map<K, Set<() => void>>, id: K, listener: () => void) => {
    const bucket = map.get(id);
    if (!bucket) return;
    bucket.delete(listener);
    if (bucket.size === 0) map.delete(id);
  };

  const collect = (target: ActiveWatchTarget, out: Set<() => void>) => {
    const bucket = target.kind === "row" ? byKey.get(target.key) : target.kind === "code" ? byCode.get(target.code) : undefined;
    if (bucket) for (const listener of bucket) out.add(listener);
  };

  return {
    get: () => current,
    isActive: (code, key) => (current.kind === "row" ? current.key === key : current.kind === "code" ? current.code === code : false),
    set: (next) => {
      if (sameActiveTarget(current, next)) return;
      const previous = current;
      current = next;
      const affected = new Set<() => void>();
      collect(previous, affected);
      collect(next, affected);
      for (const listener of affected) listener();
    },
    subscribe: (code, key, listener) => {
      addBucket(byKey, key, listener);
      addBucket(byCode, code, listener);
      return () => {
        removeBucket(byKey, key, listener);
        removeBucket(byCode, code, listener);
      };
    },
  };
}

const isUnlinkedSender = (layout: EditableLayout, sender: WindowId | null): boolean =>
  sender !== null && layout.windows.find((w) => w.id === sender)?.link === null;

export function watchActiveTarget(sender: WindowId | null, previewKey: string | null, selectedKey: string | null): ActiveWatchTarget {
  if (previewKey !== null) return { kind: "row", key: previewKey };
  const layoutState = useLayoutStore.getState();
  if (isUnlinkedSender(layoutState.layout, sender)) {
    return selectedKey === null ? { kind: "none" } : { kind: "row", key: selectedKey };
  }
  const watched = watchedSymbol(layoutState.layout, sender, useSelectionStore.getState().activeCell, layoutState.groupSymbols);
  return watched === null ? { kind: "none" } : { kind: "code", code: watched };
}

export function syncWatchActiveRows(
  activeRow: ActiveRowStore,
  sender: WindowId | null,
  preview: RowPreviewStore | null,
  selection: RowPreviewStore,
): () => void {
  const sync = () => activeRow.set(watchActiveTarget(sender, preview?.get() ?? null, selection.get()));
  sync();
  const stopLayout = useLayoutStore.subscribe(sync);
  const stopSelection = useSelectionStore.subscribe(sync);
  const stopPreview = preview?.subscribeAny(sync);
  const stopRowSelection = selection.subscribeAny(sync);
  return () => {
    stopLayout();
    stopSelection();
    stopPreview?.();
    stopRowSelection();
  };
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

export function createRowSelectionStore(): RowPreviewStore {
  let current: string | null = null;
  const listeners = new Map<string, Set<() => void>>();
  const anyListeners = new Set<() => void>();
  const notifyKey = (key: string) => {
    const bucket = listeners.get(key);
    if (bucket) for (const listener of bucket) listener();
  };
  return {
    get: () => current,
    set: (next) => {
      if (next === current) return;
      const previous = current;
      current = next;
      if (previous !== null) notifyKey(previous);
      if (next !== null) notifyKey(next);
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

export function visibleWatchRows(list: Watchlist, collapsed: readonly string[]): WatchRowRef[] {
  const hidden = new Set(collapsed);
  const rows: WatchRowRef[] = [];
  for (const section of watchSections(list)) {
    const groupId = section.group?.id ?? null;
    if (groupId !== null && hidden.has(groupId)) continue;
    for (const code of section.symbols) rows.push({ code, groupId });
  }
  return rows;
}

export function nextWatchRow(
  rows: readonly WatchRowRef[],
  step: -1 | 1,
  state: { previewKey: string | null; selectedKey?: string | null; watched: SymbolCode | null; focusedKey: string | null },
): WatchRowRef | null {
  if (rows.length === 0) return null;
  let at = -1;
  if (state.previewKey !== null) {
    at = rows.findIndex((row) => rowKey(row) === state.previewKey);
  }
  if (at < 0 && state.selectedKey != null) {
    at = rows.findIndex((row) => rowKey(row) === state.selectedKey);
  }
  if (at < 0 && state.watched !== null) {
    if (state.focusedKey !== null) {
      at = rows.findIndex((row) => rowKey(row) === state.focusedKey && row.code === state.watched);
    }
    if (at < 0) {
      at = rows.findIndex((row) => row.code === state.watched);
    }
  }
  if (at < 0) return step === 1 ? rows[0]! : rows[rows.length - 1]!;
  const next = Math.max(0, Math.min(rows.length - 1, at + step));
  return next === at ? null : rows[next]!;
}

export function resolveWatchRow(
  sender: WindowId,
  rows: readonly WatchRowRef[],
  step: -1 | 1,
  state: { previewKey: string | null; selectedKey?: string | null; focusedKey: string | null },
): WatchRowRef | null {
  const { layout, groupSymbols } = useLayoutStore.getState();
  if (isUnlinkedSender(layout, sender)) {
    return nextWatchRow(rows, step, {
      previewKey: state.previewKey,
      selectedKey: state.selectedKey ?? null,
      watched: null,
      focusedKey: state.focusedKey,
    });
  }
  const watched = watchedSymbol(layout, sender, useSelectionStore.getState().activeCell, groupSymbols);
  return nextWatchRow(rows, step, { previewKey: state.previewKey, selectedKey: null, watched, focusedKey: state.focusedKey });
}

export function watchKeyStep(event: WatchKeyEvent): -1 | 1 | null {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
  if (wizardVisible(useAccountStore.getState().status, useWizardStore.getState().open)) return null;
  if (useSelectionStore.getState().dialog !== null || ownsChartKeyboard(event) || isTypingTarget(event.target)) return null;
  if (event.target instanceof Element && event.target.closest("[role=dialog], [role=alertdialog], [role=menu]") !== null) return null;
  return event.key === "ArrowDown" ? 1 : -1;
}

function focusedRowKey(scroller: HTMLElement | null): string | null {
  const active = document.activeElement;
  if (!scroller || !(active instanceof Element) || !scroller.contains(active)) return null;
  return active.closest<HTMLElement>("li[data-row]")?.dataset.row ?? null;
}

function focusAndRevealRow(scroller: HTMLElement | null, key: string, revealOffscreen?: (key: string) => boolean) {
  if (!scroller) return;
  const selector = `li[data-row="${CSS.escape(key)}"]`;
  const line = scroller.querySelector<HTMLElement>(selector);
  const button = line?.querySelector<HTMLElement>("[data-main]");
  if (!line || !button) {
    if (revealOffscreen?.(key)) {
      requestAnimationFrame(() => {
        scroller.querySelector<HTMLElement>(`${selector} [data-main]`)?.focus({ preventScroll: true });
      });
    }
    return;
  }
  button.focus({ preventScroll: true });
  const room = scroller.getBoundingClientRect();
  const at = line.getBoundingClientRect();
  if (at.bottom > room.bottom) scroller.scrollTop += at.bottom - room.bottom;
  else if (at.top < room.top) scroller.scrollTop -= room.top - at.top;
}

interface UseWatchKeysOptions {
  enabled: boolean;
  sender: WindowId | null;
  list: Watchlist;
  collapsed: readonly string[];
  scroller: RefObject<HTMLElement | null>;
  preview: RowPreviewStore;
  selection: RowPreviewStore;
  revealOffscreen?: (key: string) => boolean;
}

export function useWatchKeys({ enabled, sender, list, collapsed, scroller, preview, selection, revealOffscreen }: UseWatchKeysOptions) {
  const queryClient = useQueryClient();
  const latest = useRef({ list, collapsed, revealOffscreen });
  latest.current = { list, collapsed, revealOffscreen };

  useEffect(() => {
    if (!enabled || sender === null) return;
    const unregister = registerWatchWindow(sender);
    let pending: WatchRowRef | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const commitRow = (row: WatchRowRef) => {
      const layoutStore = useLayoutStore.getState();
      if (isUnlinkedSender(layoutStore.layout, sender)) {
        selection.set(rowKey(row));
        return;
      }
      const cellId = useSelectionStore.getState().activeCell;
      const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
      const { notice } = layoutStore.sendSymbol(sender, cellId, info ?? { code: row.code });
      if (notice) useSelectionStore.getState().showToast(notice);
    };

    const commitPending = () => {
      if (pending === null) return;
      const target = pending;
      pending = null;
      clearTimer();
      commitRow(target);
      preview.set(null);
    };

    const cancelPending = () => {
      if (pending === null && timer === null) return;
      pending = null;
      clearTimer();
      preview.set(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeWatchWindow() !== sender) return;
      if (scroller.current?.closest("[inert]") != null) return;
      const step = watchKeyStep(event);
      if (step === null) return;
      const rows = visibleWatchRows(latest.current.list, latest.current.collapsed);
      if (rows.length > 0) event.preventDefault();
      const next = resolveWatchRow(sender, rows, step, {
        previewKey: preview.get(),
        selectedKey: selection.get(),
        focusedKey: focusedRowKey(scroller.current),
      });
      if (next === null) return;
      const key = rowKey(next);
      if (event.repeat) {
        pending = next;
        preview.set(key);
        focusAndRevealRow(scroller.current, key, latest.current.revealOffscreen);
        clearTimer();
        timer = setTimeout(commitPending, WATCH_REPEAT_COMMIT_MS);
        return;
      }
      pending = null;
      clearTimer();
      commitRow(next);
      preview.set(null);
      focusAndRevealRow(scroller.current, key, latest.current.revealOffscreen);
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
  }, [enabled, sender, scroller, queryClient, preview, selection]);
}
