import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { symbolInfoQuery } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { rowKey, type WatchRowRef, type WatchSection } from "../../lib/watchlist";
import { useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import {
  isListKeyBlocked,
  isUnlinkedSender,
  LIST_REPEAT_COMMIT_MS,
  type ListKeyEvent,
  useListKeyNav,
} from "../list/listKeys";

export const WATCH_REPEAT_COMMIT_MS = LIST_REPEAT_COMMIT_MS;

export type WatchKeyEvent = ListKeyEvent;

export type WatchKeyStep =
  | { readonly axis: "row"; readonly step: -1 | 1 }
  | { readonly axis: "col"; readonly step: -1 | 1 };

export interface WatchRowBoard {
  readonly cols: number;
  readonly cells: readonly (readonly WatchRowRef[])[];
}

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

export function watchRowsOf(sections: readonly WatchSection[], collapsed: readonly string[]): WatchRowRef[] {
  return sections.flatMap(({ group, symbols }) => (collapsed.includes(group.id) ? [] : symbols.map((code) => ({ code, groupId: group.id }))));
}

function findRow(board: WatchRowBoard, matches: (row: WatchRowRef) => boolean): { readonly cell: number; readonly row: number } | null {
  for (const [cell, rows] of board.cells.entries()) {
    const row = rows.findIndex(matches);
    if (row >= 0) return { cell, row };
  }
  return null;
}

function nextRowBelow(board: WatchRowBoard, at: { readonly cell: number; readonly row: number }, step: -1 | 1): WatchRowRef | null {
  const inCell = board.cells[at.cell]![at.row + step];
  if (inCell) return inCell;
  for (let cell = at.cell + step * board.cols; cell >= 0 && cell < board.cells.length; cell += step * board.cols) {
    const rows = board.cells[cell]!;
    if (rows.length > 0) return rows[step === 1 ? 0 : rows.length - 1]!;
  }
  return null;
}

function nextRowBeside(board: WatchRowBoard, at: { readonly cell: number; readonly row: number }, step: -1 | 1): WatchRowRef | null {
  const first = at.cell - (at.cell % board.cols);
  for (let cell = at.cell + step; cell >= first && cell < first + board.cols; cell += step) {
    const rows = board.cells[cell] ?? [];
    if (rows.length > 0) return rows[Math.min(at.row, rows.length - 1)]!;
  }
  return null;
}

export function nextWatchRow(
  board: WatchRowBoard,
  move: WatchKeyStep,
  state: { previewKey: string | null; selectedKey?: string | null; watched: SymbolCode | null; focusedKey: string | null },
): WatchRowRef | null {
  const filled = board.cells.filter((rows) => rows.length > 0);
  if (filled.length === 0) return null;
  const { previewKey, selectedKey = null, watched, focusedKey } = state;
  const byKey = (key: string | null) => (key === null ? null : findRow(board, (row) => rowKey(row) === key));
  const at =
    byKey(previewKey)
    ?? byKey(selectedKey)
    ?? (watched === null ? null : findRow(board, (row) => row.code === watched && rowKey(row) === focusedKey) ?? findRow(board, (row) => row.code === watched));
  if (at === null) return move.step === 1 ? filled[0]![0]! : filled.at(-1)!.at(-1)!;
  return move.axis === "row" ? nextRowBelow(board, at, move.step) : nextRowBeside(board, at, move.step);
}

export function nextWatchRowAfterRemoval(
  board: WatchRowBoard,
  removed: WatchRowRef,
  wholeList = false,
): WatchRowRef | null {
  const at = findRow(board, (row) => rowKey(row) === rowKey(removed));
  if (at === null) return null;
  const cellRows = board.cells[at.cell]!;
  const gone = (row: WatchRowRef) => (wholeList ? row.code === removed.code : rowKey(row) === rowKey(removed));
  for (let i = at.row + 1; i < cellRows.length; i += 1) {
    if (!gone(cellRows[i]!)) return cellRows[i]!;
  }
  for (let i = at.row - 1; i >= 0; i -= 1) {
    if (!gone(cellRows[i]!)) return cellRows[i]!;
  }
  return null;
}

export function commitWatchRow(
  activeSender: WindowId,
  row: WatchRowRef,
  queryClient: QueryClient,
  selection: RowPreviewStore,
): void {
  const layoutStore = useLayoutStore.getState();
  if (isUnlinkedSender(layoutStore.layout, activeSender)) {
    selection.set(rowKey(row));
    return;
  }
  const cellId = useSelectionStore.getState().activeCell;
  const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
  const { notice } = layoutStore.sendSymbol(activeSender, cellId, info ?? { code: row.code });
  if (notice) useSelectionStore.getState().showToast(notice);
}

export function resolveWatchRow(
  sender: WindowId,
  board: WatchRowBoard,
  move: WatchKeyStep,
  state: { previewKey: string | null; selectedKey?: string | null; focusedKey: string | null },
): WatchRowRef | null {
  const { layout, groupSymbols } = useLayoutStore.getState();
  if (isUnlinkedSender(layout, sender)) return nextWatchRow(board, move, { ...state, watched: null });
  const watched = watchedSymbol(layout, sender, useSelectionStore.getState().activeCell, groupSymbols);
  return nextWatchRow(board, move, { previewKey: state.previewKey, watched, focusedKey: state.focusedKey });
}

export function watchKeyStep(event: WatchKeyEvent, multiColumn = false): WatchKeyStep | null {
  if (isListKeyBlocked(event)) return null;
  if (event.key === "ArrowUp") return { axis: "row", step: -1 };
  if (event.key === "ArrowDown") return { axis: "row", step: 1 };
  if (!multiColumn) return null;
  if (event.key === "ArrowLeft") return { axis: "col", step: -1 };
  if (event.key === "ArrowRight") return { axis: "col", step: 1 };
  return null;
}

function focusedRowKey(scroller: HTMLElement | null): string | null {
  const active = document.activeElement;
  if (!scroller || !(active instanceof Element) || !scroller.contains(active)) return null;
  return active.closest<HTMLElement>("li[data-row]")?.dataset.row ?? null;
}

interface UseWatchKeysOptions {
  enabled: boolean;
  sender: WindowId | null;
  board: WatchRowBoard;
  scroller: RefObject<HTMLElement | null>;
  preview: RowPreviewStore;
  selection: RowPreviewStore;
  focusRow(key: string): void;
}

export function useWatchKeys({ enabled, sender, board, scroller, preview, selection, focusRow }: UseWatchKeysOptions) {
  const queryClient = useQueryClient();

  useListKeyNav<WatchRowRef, WatchKeyStep>({
    enabled,
    sender,
    scroller,
    parseEvent: (event) => watchKeyStep(event, board.cells.length > 1),
    resolve: (step) => ({
      hasRows: board.cells.some((rows) => rows.length > 0),
      next: sender === null
        ? null
        : resolveWatchRow(sender, board, step, {
          previewKey: preview.get(),
          selectedKey: selection.get(),
          focusedKey: focusedRowKey(scroller.current),
        }),
      repeatable: true,
    }),
    onPreview: (row) => {
      const key = rowKey(row);
      preview.set(key);
      focusRow(key);
    },
    onCommit: (row, fromRepeat) => {
      if (sender !== null) commitWatchRow(sender, row, queryClient, selection);
      preview.set(null);
      if (!fromRepeat) focusRow(rowKey(row));
    },
    onCancelPreview: () => {
      preview.set(null);
    },
  });
}
