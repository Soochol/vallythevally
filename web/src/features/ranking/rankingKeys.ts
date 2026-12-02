import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import type { LinkColor } from "../../api/generated/LinkColor";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { symbolInfoQuery } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isFollowsWindow, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import {
  isListKeyBlocked,
  type ListKeyEvent,
  revealElementInScroller,
  useListKeyNav,
} from "../list/listKeys";

export type RankingKeyAction = "up" | "down" | "home" | "end";

export interface RankingActiveRowStore {
  get(): SymbolCode | null;
  isActive(code: SymbolCode): boolean;
  subscribe(code: SymbolCode, listener: () => void): () => void;
  setPreview(code: SymbolCode | null): void;
  clearPreview(): void;
  reset(): void;
  commit(queryClient: QueryClient, row: RankingRow, unlistedNotice: string): void;
  openInCell(queryClient: QueryClient, row: RankingRow, unlistedNotice: string): void;
  connect(): () => void;
}

interface ExternalRankingState {
  readonly link: LinkColor | null;
  readonly watched: SymbolCode | null;
}

const RANKING_KEY_ACTIONS: Readonly<Record<string, RankingKeyAction>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
};

function readExternalState(sender: WindowId): ExternalRankingState {
  const layoutState = useLayoutStore.getState();
  const link = layoutState.layout.windows.find((w) => w.id === sender)?.link ?? null;
  if (link === null) return { link: null, watched: null };
  const watched = watchedSymbol(layoutState.layout, sender, useSelectionStore.getState().activeCell, layoutState.groupSymbols);
  return { link, watched };
}

export function createRankingActiveRowStore(sender: WindowId): RankingActiveRowStore {
  const initialExternal = readExternalState(sender);
  let previewCode: SymbolCode | null = null;
  let localSelection: SymbolCode | null = null;
  let lastLink: LinkColor | null = initialExternal.link;
  let lastWatched: SymbolCode | null = initialExternal.watched;
  let current: SymbolCode | null = initialExternal.watched;
  const byCode = new Map<SymbolCode, Set<() => void>>();

  const collect = (code: SymbolCode | null, out: Set<() => void>) => {
    if (code === null) return;
    const bucket = byCode.get(code);
    if (bucket) for (const listener of bucket) out.add(listener);
  };

  const setCurrent = (next: SymbolCode | null) => {
    if (next === current) return;
    const previous = current;
    current = next;
    const affected = new Set<() => void>();
    collect(previous, affected);
    collect(next, affected);
    for (const listener of affected) listener();
  };

  const recompute = () => {
    setCurrent(previewCode ?? localSelection ?? lastWatched);
  };

  const syncExternal = () => {
    const external = readExternalState(sender);
    if (external.link !== lastLink || external.watched !== lastWatched) {
      localSelection = null;
      lastLink = external.link;
      lastWatched = external.watched;
    }
    recompute();
  };

  const commit = (queryClient: QueryClient, row: RankingRow, unlistedNotice: string) => {
    const layoutStore = useLayoutStore.getState();
    const external = readExternalState(sender);
    if (!row.listed) {
      previewCode = null;
      lastLink = external.link;
      lastWatched = external.watched;
      localSelection = row.code;
      recompute();
      useSelectionStore.getState().showToast(unlistedNotice);
      return;
    }
    const hasFollower = external.link !== null && layoutStore.layout.windows.some((w) => w.link === external.link && isFollowsWindow(w));
    if (external.link === null || !hasFollower) {
      previewCode = null;
      lastLink = external.link;
      lastWatched = external.watched;
      localSelection = row.code;
      recompute();
      return;
    }
    previewCode = null;
    localSelection = null;
    const cellId = useSelectionStore.getState().activeCell;
    const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
    const { notice } = layoutStore.sendSymbol(sender, cellId, info ?? { code: row.code, name: row.name });
    syncExternal();
    if (notice) useSelectionStore.getState().showToast(notice);
  };

  return {
    get: () => current,
    isActive: (code) => current === code,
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
    setPreview: (code) => {
      previewCode = code;
      recompute();
    },
    clearPreview: () => {
      if (previewCode === null) return;
      previewCode = null;
      recompute();
    },
    reset: () => {
      previewCode = null;
      localSelection = null;
      syncExternal();
    },
    commit,
    openInCell: (queryClient, row, unlistedNotice) => {
      if (!row.listed) {
        commit(queryClient, row, unlistedNotice);
        return;
      }
      const layoutStore = useLayoutStore.getState();
      const external = readExternalState(sender);
      if (external.link === null) {
        previewCode = null;
        lastLink = external.link;
        lastWatched = external.watched;
        localSelection = row.code;
        const cellId = useSelectionStore.getState().activeCell;
        const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.code).queryKey);
        const { notice } = layoutStore.setSymbol(cellId, info ?? { code: row.code, name: row.name });
        recompute();
        if (notice) useSelectionStore.getState().showToast(notice);
        return;
      }
      commit(queryClient, row, unlistedNotice);
    },
    connect: () => {
      syncExternal();
      const stopLayout = useLayoutStore.subscribe(syncExternal);
      const stopSelection = useSelectionStore.subscribe(syncExternal);
      return () => {
        stopLayout();
        stopSelection();
      };
    },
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

export function findRankingRowElement(root: ParentNode | null, code: SymbolCode): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`tbody tr[data-code="${CSS.escape(code)}"]`) ?? null;
}

export function focusAndRevealRankingRow(scroller: HTMLElement | null, code: SymbolCode): void {
  if (!scroller) return;
  const line = findRankingRowElement(scroller, code);
  if (!line) return;
  line.focus({ preventScroll: true });
  const head = scroller.querySelector<HTMLElement>("thead");
  const room = scroller.getBoundingClientRect();
  const topInset = head ? Math.max(0, head.getBoundingClientRect().bottom - room.top) : 0;
  revealElementInScroller(scroller, line, topInset);
}

export interface UseRankingKeysOptions {
  enabled: boolean;
  sender: WindowId;
  rows: readonly RankingRow[];
  scroller: RefObject<HTMLElement | null>;
  activeRow: RankingActiveRowStore;
  resetKey: string;
  unlistedNotice: string;
}

export function useRankingKeys({
  enabled,
  sender,
  rows,
  scroller,
  activeRow,
  resetKey,
  unlistedNotice,
}: UseRankingKeysOptions): void {
  const queryClient = useQueryClient();

  useListKeyNav<RankingRow, RankingKeyAction>({
    enabled,
    sender,
    scroller,
    resetKey,
    parseEvent: rankingKeyAction,
    resolve: (action) => ({
      hasRows: rows.length > 0,
      next: nextRankingRow(rows, action, activeRow.get()),
      repeatable: action === "up" || action === "down",
    }),
    onPreview: (row) => {
      activeRow.setPreview(row.code);
      focusAndRevealRankingRow(scroller.current, row.code);
    },
    onCommit: (row, fromRepeat) => {
      activeRow.commit(queryClient, row, unlistedNotice);
      if (!fromRepeat) focusAndRevealRankingRow(scroller.current, row.code);
    },
    onCancelPreview: () => {
      activeRow.clearPreview();
    },
  });
}
