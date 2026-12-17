import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import {
  assignCellSlot,
  clearListFromGrid,
  DEFAULT_WATCH_GRID,
  resolveCellSlots,
  sameWatchGrid,
  type WatchGrid,
} from "../../layout/windows/watchGrid";
import { toward } from "../../lib/josa";
import {
  createList,
  deleteList,
  dropRowAcrossLists,
  MAX_WATCH_GROUPS,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  moveMemoAcrossLists,
  renameList,
  validateWatchlistName,
  type WatchRowRef,
} from "../../lib/watchlist";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { removalUndo } from "./removalUndo";

export type WatchlistNameError = "empty" | "too_long" | "duplicate" | "limit" | "missing";

export function watchlistNameError(reason: WatchlistNameError): string {
  switch (reason) {
    case "empty": return "목록 이름을 입력하세요";
    case "too_long": return `목록 이름은 ${MAX_WATCHLIST_NAME}자까지입니다`;
    case "duplicate": return "같은 이름의 목록이 이미 있습니다";
    case "limit": return `목록은 ${MAX_WATCHLISTS}개까지입니다`;
    case "missing": return "목록을 찾을 수 없습니다";
  }
}

function rawWatchGridOf(windowId: WindowId): WatchGrid | undefined {
  const window = useLayoutStore.getState().layout.windows.find((w) => w.id === windowId);
  return window?.kind === "watchlist" ? window.grid : undefined;
}

export function createWatchlistInCell(
  windowId: WindowId,
  cell: number,
  rawName: string,
): { ok: true; list: Watchlist } | { ok: false; reason: "empty" | "too_long" | "duplicate" | "limit" } {
  const store = useWatchlistStore.getState();
  if (store.lists.length >= MAX_WATCHLISTS) return { ok: false, reason: "limit" };
  const checked = validateWatchlistName(store.lists, rawName);
  if (!checked.ok) return checked;
  const id = crypto.randomUUID();
  const firstGroupId = crypto.randomUUID();
  const previousGrid = rawWatchGridOf(windowId);
  const removal = store.editListsWithUndo((lists) => createList(lists, id, checked.name, firstGroupId));
  if (!removal) return { ok: false, reason: "limit" };
  const nextLists = useWatchlistStore.getState().lists;
  const created = nextLists.find((list) => list.id === id)!;
  const knownIds = nextLists.map((list) => list.id);
  const layoutStore = useLayoutStore.getState();
  const layoutId = layoutStore.layout.id;
  layoutStore.setWindowWatchGrid(windowId, assignCellSlot(previousGrid ?? DEFAULT_WATCH_GRID, cell, id, knownIds));
  const expectedGrid = rawWatchGridOf(windowId);
  const undo = removalUndo(removal, {
    onRestore: () => {
      const currentLayout = useLayoutStore.getState();
      if (currentLayout.layout.id === layoutId && sameWatchGrid(rawWatchGridOf(windowId), expectedGrid)) {
        currentLayout.setWindowWatchGrid(windowId, previousGrid ?? null);
      }
    },
  });
  useSelectionStore.getState().showToast(`'${created.name}' 목록을 만들었습니다`, undo ?? undefined);
  return { ok: true, list: created };
}

export function renameWatchlist(
  listId: string,
  rawName: string,
): { ok: true } | { ok: false; reason: "empty" | "too_long" | "duplicate" | "missing" } {
  const store = useWatchlistStore.getState();
  const current = store.lists.find((list) => list.id === listId);
  if (!current) return { ok: false, reason: "missing" };
  const checked = validateWatchlistName(store.lists, rawName, listId);
  if (!checked.ok) return checked;
  if (current.name === checked.name) return { ok: true };
  const removal = store.editListsWithUndo((lists) => renameList(lists, listId, checked.name));
  if (!removal) return { ok: false, reason: "missing" };
  useSelectionStore.getState().showToast(`목록 이름을 '${checked.name}'${toward(checked.name).slice(checked.name.length)} 바꿨습니다`, removalUndo(removal) ?? undefined);
  return { ok: true };
}

export function deleteWatchlist(listId: string): boolean {
  const store = useWatchlistStore.getState();
  if (store.lists.length <= 1) return false;
  const target = store.lists.find((list) => list.id === listId);
  if (!target) return false;
  const knownIds = store.lists.map((list) => list.id);
  const snapshots: { readonly windowId: WindowId; readonly grid: WatchGrid | undefined }[] = [];
  for (const window of useLayoutStore.getState().layout.windows) {
    if (window.kind !== "watchlist") continue;
    if (resolveCellSlots(window.grid ?? DEFAULT_WATCH_GRID, knownIds).includes(listId)) {
      snapshots.push({ windowId: window.id, grid: window.grid });
    }
  }
  const removal = store.editListsWithUndo((lists) => deleteList(lists, listId));
  if (!removal) return false;
  const layoutStore = useLayoutStore.getState();
  const layoutId = layoutStore.layout.id;
  const restoredSnapshots: { readonly windowId: WindowId; readonly previous: WatchGrid | undefined; readonly expected: WatchGrid | undefined }[] = [];
  for (const snapshot of snapshots) {
    layoutStore.setWindowWatchGrid(snapshot.windowId, clearListFromGrid(snapshot.grid ?? DEFAULT_WATCH_GRID, listId, knownIds));
    restoredSnapshots.push({ windowId: snapshot.windowId, previous: snapshot.grid, expected: rawWatchGridOf(snapshot.windowId) });
  }
  const undo = removalUndo(removal, {
    onRestore: () => {
      const currentLayout = useLayoutStore.getState();
      if (currentLayout.layout.id !== layoutId) return;
      for (const snapshot of restoredSnapshots) {
        if (sameWatchGrid(rawWatchGridOf(snapshot.windowId), snapshot.expected)) {
          currentLayout.setWindowWatchGrid(snapshot.windowId, snapshot.previous ?? null);
        }
      }
    },
  });
  useSelectionStore.getState().showToast(`'${target.name}' 목록을 지웠습니다`, undo ?? undefined);
  return true;
}

export function dropRowAcrossListsAction(
  fromListId: string,
  row: WatchRowRef,
  toListId: string,
  targetGroupId: string,
  before: SymbolCode | null,
  how: "copy" | "move",
  symbolName: string,
): boolean {
  const store = useWatchlistStore.getState();
  const toList = store.lists.find((list) => list.id === toListId);
  if (!toList) return false;
  let refusal: "already" | "missing" | null = null;
  const removal = store.editListsWithUndo((lists) => {
    const result = dropRowAcrossLists(lists, fromListId, row, toListId, targetGroupId, before, how);
    if (result.kind === "refused") {
      refusal = result.reason;
      return null;
    }
    return result.lists;
  });
  if (!removal) {
    if (refusal === "already") useSelectionStore.getState().showToast(`이미 ${toList.name}에 있습니다`);
    return false;
  }
  const message = how === "move" ? `${symbolName} · ${toward(toList.name)} 옮겼습니다` : `${symbolName} · ${toList.name}에 넣었습니다`;
  useSelectionStore.getState().showToast(message, removalUndo(removal) ?? undefined);
  return true;
}

export function moveMemoAcrossListsAction(
  fromListId: string,
  groupId: string,
  toListId: string,
  beforeGroupId: string | null,
): boolean {
  const store = useWatchlistStore.getState();
  const fromList = store.lists.find((list) => list.id === fromListId);
  const toList = store.lists.find((list) => list.id === toListId);
  const group = fromList?.groups.find((candidate) => candidate.id === groupId);
  if (!fromList || !toList || !group) return false;
  const fallbackGroupId = crypto.randomUUID();
  let refusal: "missing" | "limit" | null = null;
  const removal = store.editListsWithUndo((lists) => {
    const result = moveMemoAcrossLists(lists, fromListId, groupId, toListId, beforeGroupId, fallbackGroupId);
    if (result.kind === "refused") {
      refusal = result.reason;
      return null;
    }
    return result.lists;
  });
  if (!removal) {
    if (refusal === "limit") useSelectionStore.getState().showToast(`${toList.name}에는 메모를 최대 ${MAX_WATCH_GROUPS}개까지 둘 수 있습니다`);
    return false;
  }
  const label = group.name || "메모";
  useSelectionStore.getState().showToast(`'${label}' · ${toward(toList.name)} 옮겼습니다`, removalUndo(removal) ?? undefined);
  return true;
}
