import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import {
  addGroupToCell,
  cellOfGroup,
  DEFAULT_WATCH_GRID,
  followsListOrder,
  moveGroupToCell,
  placeWatchGroups,
  resizeWatchGrid,
  revealHiddenGroups,
  type WatchGrid,
  type WatchGroupScope,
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

const scopeOf = (list: Watchlist): WatchGroupScope => ({
  groupIds: list.groups.map((group) => group.id),
  knownGroupIds: new Set(useWatchlistStore.getState().lists.flatMap((l) => l.groups.map((group) => group.id))),
});

export function resizeWatchCells(id: WindowId, list: Watchlist, cols: number, rows: number): void {
  writeWatchGrid(id, resizeWatchGrid(readWatchGrid(id), scopeOf(list), cols, rows));
}

export function revealWatchCells(id: WindowId, list: Watchlist): void {
  writeWatchGrid(id, revealHiddenGroups(readWatchGrid(id), scopeOf(list)));
}

export function placeNewWatchGroup(id: WindowId, listId: string, groupId: string, cell: number | null): void {
  const grid = readWatchGrid(id);
  const list = useWatchlistStore.getState().lists.find((l) => l.id === listId);
  if (followsListOrder(grid) || !list?.groups.some((group) => group.id === groupId)) return;
  writeWatchGrid(id, addGroupToCell(grid, scopeOf(list), groupId, cell));
}

export function moveWatchGroup(id: WindowId, list: Watchlist, group: Pick<WatchGroup, "id" | "name">, cell: number, before: string | null): void {
  const previous = readWatchGrid(id);
  if (followsListOrder(previous)) {
    useWatchlistStore.getState().moveGroupBefore(list.id, group.id, before);
    return;
  }
  const scope = scopeOf(list);
  writeWatchGrid(id, moveGroupToCell(previous, scope, group.id, cell, before));
  if (cellOfGroup(placeWatchGroups(previous, scope.groupIds), group.id) === cell) return;
  useSelectionStore.getState().showToast(`옮겼습니다: ${group.name} → 칸 ${cell + 1}`, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function shiftWatchGroup(id: WindowId, list: Watchlist, group: WatchGroup, step: -1 | 1): void {
  const grid = readWatchGrid(id);
  const placement = placeWatchGroups(grid, list.groups.map((g) => g.id));
  const cell = cellOfGroup(placement, group.id);
  const ids = placement[cell] ?? [];
  const at = ids.indexOf(group.id);
  if (at + step < 0 || at + step >= ids.length) return;
  moveWatchGroup(id, list, group, cell, step < 0 ? ids[at - 1]! : (ids[at + 2] ?? null));
}
