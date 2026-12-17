import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import {
  addGroupToCell,
  cellOfGroup,
  DEFAULT_WATCH_GRID,
  followsListOrder,
  hideGroup,
  moveGroupToCell,
  placeWatchGroups,
  resizeWatchGrid,
  showAllGroups,
  showGroup,
  type WatchGrid,
} from "../../layout/windows/watchGrid";
import { useLayoutStore, type WindowState } from "../../stores/layout";
import { undoUntilLayoutChanges } from "../../stores/layoutUndo";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";

function gridOfWindow(windows: readonly WindowState[], id: WindowId): WatchGrid {
  const window = windows.find((w) => w.id === id);
  return window?.kind === "watchlist" ? (window.grid ?? DEFAULT_WATCH_GRID) : DEFAULT_WATCH_GRID;
}

const readWatchGrid = (id: WindowId): WatchGrid => gridOfWindow(useLayoutStore.getState().layout.windows, id);

const writeWatchGrid = (id: WindowId, grid: WatchGrid): void => useLayoutStore.getState().setWindowWatchGrid(id, grid);

export const useWatchGrid = (id: WindowId): WatchGrid => useLayoutStore((s) => gridOfWindow(s.layout.windows, id));

const groupIdsOf = (list: Watchlist): string[] => list.groups.map((group) => group.id);

export function resizeWatchCells(id: WindowId, list: Watchlist, cols: number, rows: number): void {
  writeWatchGrid(id, resizeWatchGrid(readWatchGrid(id), groupIdsOf(list), cols, rows));
}

export function showAllWatchGroups(id: WindowId, list: Watchlist): void {
  writeWatchGrid(id, showAllGroups(readWatchGrid(id), groupIdsOf(list)));
}

export function showWatchGroup(id: WindowId, list: Watchlist, groupId: string): void {
  writeWatchGrid(id, showGroup(readWatchGrid(id), groupIdsOf(list), groupId));
}

export function hideWatchGroup(id: WindowId, list: Watchlist, group: Pick<WatchGroup, "id" | "name">): void {
  const previous = readWatchGrid(id);
  const next = hideGroup(previous, groupIdsOf(list), group.id);
  if (next === previous) return;
  writeWatchGrid(id, next);
  useSelectionStore.getState().showToast(`이 창에서 숨겼습니다: ${group.name}`, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function placeNewWatchGroup(id: WindowId, listId: string, groupId: string, cell: number | null): void {
  const grid = readWatchGrid(id);
  const list = useWatchlistStore.getState().lists.find((l) => l.id === listId);
  if (followsListOrder(grid) || !list?.groups.some((group) => group.id === groupId)) return;
  writeWatchGrid(id, addGroupToCell(grid, groupIdsOf(list), groupId, cell));
}

export function moveWatchGroup(id: WindowId, list: Watchlist, group: Pick<WatchGroup, "id" | "name">, cell: number, before: string | null): void {
  const previous = readWatchGrid(id);
  if (followsListOrder(previous)) {
    useWatchlistStore.getState().moveGroupBefore(list.id, group.id, before);
    return;
  }
  const groupIds = groupIdsOf(list);
  writeWatchGrid(id, moveGroupToCell(previous, groupIds, group.id, cell, before));
  if (cellOfGroup(placeWatchGroups(previous, groupIds), group.id) === cell) return;
  useSelectionStore.getState().showToast(`옮겼습니다: ${group.name} → 칸 ${cell + 1}`, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function shiftWatchGroup(id: WindowId, list: Watchlist, group: WatchGroup, step: -1 | 1): void {
  const grid = readWatchGrid(id);
  const placement = placeWatchGroups(grid, groupIdsOf(list));
  const cell = cellOfGroup(placement, group.id);
  const ids = placement[cell] ?? [];
  const at = ids.indexOf(group.id);
  if (at + step < 0 || at + step >= ids.length) return;
  moveWatchGroup(id, list, group, cell, step < 0 ? ids[at - 1]! : (ids[at + 2] ?? null));
}
