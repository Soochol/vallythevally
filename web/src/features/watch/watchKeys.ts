import { useQueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Watchlist } from "../../api/generated/Watchlist";
import { symbolInfoQuery } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { rowKey, type WatchRowRef, watchSections } from "../../lib/watchlist";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import {
  isListKeyBlocked,
  isUnlinkedSender,
  LIST_REPEAT_COMMIT_MS,
  type ListKeyEvent,
  revealElementInScroller,
  useListKeyNav,
} from "../list/listKeys";
import { flowAdjacentRow, type FlowPlan } from "./watchColumns";

export const WATCH_REPEAT_COMMIT_MS = LIST_REPEAT_COMMIT_MS;

export type WatchKeyEvent = ListKeyEvent;

export type WatchKeyStep =
  | { readonly axis: "row"; readonly step: -1 | 1 }
  | { readonly axis: "col"; readonly step: -1 | 1 }
  | { readonly axis: "page"; readonly step: -1 | 1 };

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
  const hideCollapsed = list.groups.length > 1;
  const hidden = hideCollapsed ? new Set(collapsed) : null;
  const rows: WatchRowRef[] = [];
  for (const section of watchSections(list)) {
    const groupId = section.group.id;
    if (hidden !== null && hidden.has(groupId)) continue;
    for (const code of section.symbols) rows.push({ code, groupId });
  }
  return rows;
}

export function nextWatchRow(
  rows: readonly WatchRowRef[],
  step: -1 | 1 | WatchKeyStep,
  state: { previewKey: string | null; selectedKey?: string | null; watched: SymbolCode | null; focusedKey: string | null },
  flowPlan: FlowPlan | null = null,
): WatchRowRef | null {
  if (rows.length === 0) return null;
  const move: WatchKeyStep = typeof step === "number" ? { axis: "row", step } : step;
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
  if (at < 0) return move.step === 1 ? rows[0]! : rows[rows.length - 1]!;
  if (move.axis === "row") {
    const next = Math.max(0, Math.min(rows.length - 1, at + move.step));
    return next === at ? null : rows[next]!;
  }
  if (flowPlan === null) return null;
  return flowAdjacentRow(flowPlan, rowKey(rows[at]!), { axis: move.axis, delta: move.step });
}

export function resolveWatchRow(
  sender: WindowId,
  rows: readonly WatchRowRef[],
  step: -1 | 1 | WatchKeyStep,
  state: { previewKey: string | null; selectedKey?: string | null; focusedKey: string | null },
  flowPlan: FlowPlan | null = null,
): WatchRowRef | null {
  const { layout, groupSymbols } = useLayoutStore.getState();
  if (isUnlinkedSender(layout, sender)) {
    return nextWatchRow(rows, step, {
      previewKey: state.previewKey,
      selectedKey: state.selectedKey ?? null,
      watched: null,
      focusedKey: state.focusedKey,
    }, flowPlan);
  }
  const watched = watchedSymbol(layout, sender, useSelectionStore.getState().activeCell, groupSymbols);
  return nextWatchRow(rows, step, { previewKey: state.previewKey, selectedKey: null, watched, focusedKey: state.focusedKey }, flowPlan);
}

export function watchKeyStep(event: WatchKeyEvent, multiColumn = false): WatchKeyStep | null {
  if (isListKeyBlocked(event)) return null;
  if (event.key === "ArrowUp") return { axis: "row", step: -1 };
  if (event.key === "ArrowDown") return { axis: "row", step: 1 };
  if (!multiColumn) return null;
  if (event.key === "ArrowLeft") return { axis: "col", step: -1 };
  if (event.key === "ArrowRight") return { axis: "col", step: 1 };
  if (event.key === "PageUp") return { axis: "page", step: -1 };
  if (event.key === "PageDown") return { axis: "page", step: 1 };
  return null;
}

function focusedRowKey(scroller: HTMLElement | null): string | null {
  const active = document.activeElement;
  if (!scroller || !(active instanceof Element) || !scroller.contains(active)) return null;
  return active.closest<HTMLElement>("li[data-row]")?.dataset.row ?? null;
}

function focusAndRevealRow(
  scroller: HTMLElement | null,
  key: string,
  revealOffscreen?: (key: string) => boolean,
  isFlow = false,
) {
  if (!scroller) return;
  const revealed = isFlow ? (revealOffscreen?.(key) ?? false) : false;
  const selector = `li[data-row="${CSS.escape(key)}"]`;
  const line = scroller.querySelector<HTMLElement>(selector);
  const button = line?.querySelector<HTMLElement>("[data-main]");
  if (!line || !button) {
    if (revealed || (!isFlow && revealOffscreen?.(key))) {
      requestAnimationFrame(() => {
        scroller.querySelector<HTMLElement>(`${selector} [data-main]`)?.focus({ preventScroll: true });
      });
    }
    return;
  }
  button.focus({ preventScroll: true });
  if (!isFlow) revealElementInScroller(scroller, line);
}

interface UseWatchKeysOptions {
  enabled: boolean;
  sender: WindowId | null;
  list: Watchlist;
  collapsed: readonly string[];
  scroller: RefObject<HTMLElement | null>;
  preview: RowPreviewStore;
  selection: RowPreviewStore;
  flowPlan?: FlowPlan | null;
  revealOffscreen?: (key: string) => boolean;
}

export function useWatchKeys({ enabled, sender, list, collapsed, scroller, preview, selection, flowPlan = null, revealOffscreen }: UseWatchKeysOptions) {
  const queryClient = useQueryClient();
  const isFlow = flowPlan !== null;

  const commitRow = (activeSender: WindowId, row: WatchRowRef) => {
    const layoutStore = useLayoutStore.getState();
    if (isUnlinkedSender(layoutStore.layout, activeSender)) {
      selection.set(rowKey(row));
      return;
    }
    const cellId = useSelectionStore.getState().activeCell;
    const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
    const { notice } = layoutStore.sendSymbol(activeSender, cellId, info ?? { code: row.code });
    if (notice) useSelectionStore.getState().showToast(notice);
  };

  useListKeyNav<WatchRowRef, WatchKeyStep>({
    enabled,
    sender,
    scroller,
    parseEvent: (event) => watchKeyStep(event, isFlow),
    resolve: (step) => {
      const rows = visibleWatchRows(list, collapsed);
      return {
        hasRows: rows.length > 0,
        next: sender === null
          ? null
          : resolveWatchRow(sender, rows, step, {
            previewKey: preview.get(),
            selectedKey: selection.get(),
            focusedKey: focusedRowKey(scroller.current),
          }, flowPlan),
        repeatable: true,
      };
    },
    onPreview: (row) => {
      const key = rowKey(row);
      preview.set(key);
      focusAndRevealRow(scroller.current, key, revealOffscreen, isFlow);
    },
    onCommit: (row, fromRepeat) => {
      if (sender !== null) commitRow(sender, row);
      preview.set(null);
      if (!fromRepeat) focusAndRevealRow(scroller.current, rowKey(row), revealOffscreen, isFlow);
    },
    onCancelPreview: () => {
      preview.set(null);
    },
  });
}
