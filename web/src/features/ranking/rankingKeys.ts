import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { symbolInfoQuery } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { activeListWindow, registerListWindow } from "../../stores/activeWindow";
import { isFollowsWindow, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import {
  isListKeyBlocked,
  isUnlinkedSender,
  LIST_REPEAT_COMMIT_MS,
  type ListKeyEvent,
  revealElementInScroller,
  type RowPreviewStore,
} from "../list/listKeys";

export type RankingKeyAction = "up" | "down" | "home" | "end";

export interface LocalRankingSelection {
  readonly code: SymbolCode;
  readonly watchedAtSelect: SymbolCode | null;
}

export interface LocalRankingSelectionStore {
  get(): LocalRankingSelection | null;
  set(next: LocalRankingSelection | null): void;
  subscribe(listener: () => void): () => void;
}

export interface ActiveRankingRowStore {
  get(): SymbolCode | null;
  isActive(code: SymbolCode): boolean;
  set(code: SymbolCode | null): void;
  subscribe(code: SymbolCode, listener: () => void): () => void;
}

const RANKING_KEY_ACTIONS: Readonly<Record<string, RankingKeyAction>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
};

const sameLocalSelection = (a: LocalRankingSelection | null, b: LocalRankingSelection | null): boolean =>
  a === b || (a !== null && b !== null && a.code === b.code && a.watchedAtSelect === b.watchedAtSelect);

export function createLocalRankingSelectionStore(): LocalRankingSelectionStore {
  let current: LocalRankingSelection | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next) => {
      if (sameLocalSelection(current, next)) return;
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createActiveRankingRowStore(initial: SymbolCode | null = null): ActiveRankingRowStore {
  let current: SymbolCode | null = initial;
  const byCode = new Map<SymbolCode, Set<() => void>>();

  const collect = (code: SymbolCode | null, out: Set<() => void>) => {
    if (code === null) return;
    const bucket = byCode.get(code);
    if (bucket) for (const listener of bucket) out.add(listener);
  };

  return {
    get: () => current,
    isActive: (code) => current === code,
    set: (next) => {
      if (next === current) return;
      const previous = current;
      current = next;
      const affected = new Set<() => void>();
      collect(previous, affected);
      collect(next, affected);
      for (const listener of affected) listener();
    },
    subscribe: (code, listener) => {
      let bucket = byCode.get(code);
      if (!bucket) {
        bucket = new Set();
        byCode.set(code, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) byCode.delete(code);
      };
    },
  };
}

export function rankingActiveCode(
  sender: WindowId,
  previewCode: SymbolCode | null,
  localSelection: LocalRankingSelection | null,
): SymbolCode | null {
  if (previewCode !== null) return previewCode;
  const layoutState = useLayoutStore.getState();
  if (isUnlinkedSender(layoutState.layout, sender)) {
    return localSelection?.code ?? null;
  }
  const watched = watchedSymbol(layoutState.layout, sender, useSelectionStore.getState().activeCell, layoutState.groupSymbols);
  if (localSelection !== null && localSelection.watchedAtSelect === watched) {
    return localSelection.code;
  }
  return watched;
}

export function syncRankingActiveRows(
  activeRow: ActiveRankingRowStore,
  sender: WindowId,
  preview: RowPreviewStore,
  selection: LocalRankingSelectionStore,
): () => void {
  const sync = () => activeRow.set(rankingActiveCode(sender, preview.get(), selection.get()));
  sync();
  const stopLayout = useLayoutStore.subscribe(sync);
  const stopSelection = useSelectionStore.subscribe(sync);
  const stopPreview = preview.subscribeAny(sync);
  const stopLocalSelection = selection.subscribe(sync);
  return () => {
    stopLayout();
    stopSelection();
    stopPreview();
    stopLocalSelection();
  };
}

export function rankingKeyAction(event: ListKeyEvent): RankingKeyAction | null {
  const action = RANKING_KEY_ACTIONS[event.key];
  if (action === undefined || isListKeyBlocked(event)) return null;
  return action;
}

export function nextRankingRow(
  rows: readonly RankingRow[],
  action: RankingKeyAction,
  currentCode: SymbolCode | null,
): RankingRow | null {
  if (rows.length === 0) return null;
  if (action === "home") {
    const first = rows[0]!;
    return first.code === currentCode ? null : first;
  }
  if (action === "end") {
    const last = rows[rows.length - 1]!;
    return last.code === currentCode ? null : last;
  }
  const step = action === "down" ? 1 : -1;
  const at = currentCode === null ? -1 : rows.findIndex((row) => row.code === currentCode);
  if (at < 0) return step === 1 ? rows[0]! : rows[rows.length - 1]!;
  const next = Math.max(0, Math.min(rows.length - 1, at + step));
  return next === at ? null : rows[next]!;
}

export function resolveRankingRow(
  sender: WindowId,
  rows: readonly RankingRow[],
  action: RankingKeyAction,
  state: { previewCode: SymbolCode | null; localSelection: LocalRankingSelection | null },
): RankingRow | null {
  const currentCode = rankingActiveCode(sender, state.previewCode, state.localSelection);
  return nextRankingRow(rows, action, currentCode);
}

export function commitRankingRow(
  queryClient: QueryClient,
  sender: WindowId,
  row: RankingRow,
  selection: LocalRankingSelectionStore,
  unlistedNotice: string,
): void {
  const layoutStore = useLayoutStore.getState();
  const { layout, groupSymbols } = layoutStore;
  const unlinked = isUnlinkedSender(layout, sender);
  if (!row.listed) {
    const watchedAtSelect = unlinked
      ? null
      : watchedSymbol(layout, sender, useSelectionStore.getState().activeCell, groupSymbols);
    selection.set({ code: row.code, watchedAtSelect });
    useSelectionStore.getState().showToast(unlistedNotice);
    return;
  }
  const link = layout.windows.find((w) => w.id === sender)?.link ?? null;
  const hasFollower = link !== null && layout.windows.some((w) => w.link === link && isFollowsWindow(w));
  if (link === null || !hasFollower) {
    selection.set({ code: row.code, watchedAtSelect: null });
    return;
  }
  selection.set(null);
  const cellId = useSelectionStore.getState().activeCell;
  const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
  const { notice } = layoutStore.sendSymbol(sender, cellId, info ?? { code: row.code, name: row.name });
  if (notice) useSelectionStore.getState().showToast(notice);
}

export function openRankingRowInCell(
  queryClient: QueryClient,
  sender: WindowId,
  row: RankingRow,
  selection: LocalRankingSelectionStore,
  unlistedNotice: string,
): void {
  if (!row.listed) {
    commitRankingRow(queryClient, sender, row, selection, unlistedNotice);
    return;
  }
  const layoutStore = useLayoutStore.getState();
  if (isUnlinkedSender(layoutStore.layout, sender)) {
    const cellId = useSelectionStore.getState().activeCell;
    const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
    const { notice } = layoutStore.setSymbol(cellId, info ?? { code: row.code, name: row.name });
    selection.set({ code: row.code, watchedAtSelect: null });
    if (notice) useSelectionStore.getState().showToast(notice);
    return;
  }
  commitRankingRow(queryClient, sender, row, selection, unlistedNotice);
}

export function focusAndRevealRankingRow(scroller: HTMLElement | null, code: SymbolCode): void {
  if (!scroller) return;
  const line = scroller.querySelector<HTMLElement>(`tbody tr[data-code="${CSS.escape(code)}"]`);
  if (!line) return;
  line.focus({ preventScroll: true });
  const head = scroller.querySelector<HTMLElement>("thead");
  const room = scroller.getBoundingClientRect();
  const topInset = head ? Math.max(0, head.getBoundingClientRect().bottom - room.top) : 0;
  revealElementInScroller(scroller, line, topInset);
}

interface UseRankingKeysOptions {
  enabled: boolean;
  sender: WindowId;
  rows: readonly RankingRow[];
  scroller: RefObject<HTMLElement | null>;
  preview: RowPreviewStore;
  selection: LocalRankingSelectionStore;
  resetKey: string;
  unlistedNotice: string;
}

export function useRankingKeys({
  enabled,
  sender,
  rows,
  scroller,
  preview,
  selection,
  resetKey,
  unlistedNotice,
}: UseRankingKeysOptions): void {
  const queryClient = useQueryClient();
  const latest = useRef({ rows, unlistedNotice });
  latest.current = { rows, unlistedNotice };

  useEffect(() => {
    if (!enabled) return;
    const unregister = registerListWindow(sender);
    let pending: RankingRow | null = null;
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
      commitRankingRow(queryClient, sender, target, selection, latest.current.unlistedNotice);
      preview.set(null);
    };

    const cancelPending = () => {
      if (pending === null && timer === null) return;
      pending = null;
      clearTimer();
      preview.set(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeListWindow() !== sender) return;
      if (scroller.current?.closest("[inert]") != null) return;
      const action = rankingKeyAction(event);
      if (action === null) return;
      const currentRows = latest.current.rows;
      if (currentRows.length > 0) event.preventDefault();
      const next = resolveRankingRow(sender, currentRows, action, {
        previewCode: preview.get(),
        localSelection: selection.get(),
      });
      if (next === null) return;
      if (event.repeat && (action === "up" || action === "down")) {
        pending = next;
        preview.set(next.code);
        focusAndRevealRankingRow(scroller.current, next.code);
        clearTimer();
        timer = setTimeout(commitPending, LIST_REPEAT_COMMIT_MS);
        return;
      }
      pending = null;
      clearTimer();
      commitRankingRow(queryClient, sender, next, selection, latest.current.unlistedNotice);
      preview.set(null);
      focusAndRevealRankingRow(scroller.current, next.code);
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
  }, [enabled, sender, scroller, queryClient, preview, selection, resetKey]);
}
