import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import {
  addGroupToCell,
  arrangeCell,
  assignCellSlot,
  cellOfGroup,
  DEFAULT_WATCH_GRID,
  followsListOrder,
  hideGroup,
  moveGroupToCell,
  placeWatchGroups,
  resizeWatchGrid,
  resizeWatchGridSlots,
  resolveCellSlots,
  watchCellCount,
  type WatchGrid,
} from "../../layout/windows/watchGrid";
import { toward } from "../../lib/josa";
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

export function assignWatchCell(id: WindowId, cell: number, listId: string | null, knownIds: readonly string[]): void {
  const previous = readWatchGrid(id);
  const resolved = resolveCellSlots(previous, knownIds);
  const was = resolved[cell] ?? null;
  if (was === listId) return;
  const count = watchCellCount(previous);
  const other = listId === null ? -1 : resolved.indexOf(listId);
  writeWatchGrid(id, assignCellSlot(previous, cell, listId, knownIds));
  if (listId === null) return;
  const swapped = other >= 0 && other !== cell && other < count && was !== null;
  const name = useWatchlistStore.getState().lists.find((list) => list.id === listId)?.name ?? "";
  const text = swapped
    ? `칸 ${cell + 1}과 칸 ${other + 1}의 자리를 바꿨습니다`
    : `칸 ${cell + 1}에 ${name} 목록을 놓았습니다`;
  useSelectionStore.getState().showToast(text, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function resizeWatchSlots(id: WindowId, cols: number, rows: number, knownIds: readonly string[]): void {
  writeWatchGrid(id, resizeWatchGridSlots(readWatchGrid(id), cols, rows, knownIds));
}

export function resizeWatchCells(id: WindowId, list: Watchlist, cols: number, rows: number): void {
  writeWatchGrid(id, resizeWatchGrid(readWatchGrid(id), groupIdsOf(list), cols, rows));
}

export function hideWatchGroup(id: WindowId, list: Watchlist, group: Pick<WatchGroup, "id" | "name">): void {
  const previous = readWatchGrid(id);
  const next = hideGroup(previous, groupIdsOf(list), group.id);
  if (next === previous) return;
  writeWatchGrid(id, next);
  useSelectionStore.getState().showToast(group.name === "" ? "이 창에서 숨겼습니다" : `이 창에서 숨겼습니다: ${group.name}`, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function settleWatchGrid(id: WindowId, list: Watchlist): void {
  const grid = readWatchGrid(id);
  if ((grid.cells?.length ?? 0) > 0 || followsListOrder(grid)) return;
  const groupIds = groupIdsOf(list);
  writeWatchGrid(id, arrangeCell(grid, groupIds, 0, placeWatchGroups(grid, groupIds)[0]!));
}

export function arrangeWatchCell(id: WindowId, list: Watchlist, cell: number, ids: readonly string[]): (() => void) | null {
  const previous = readWatchGrid(id);
  if (followsListOrder(previous)) return null;
  writeWatchGrid(id, arrangeCell(previous, groupIdsOf(list), cell, ids));
  const written = readWatchGrid(id);
  return () => {
    if (readWatchGrid(id) === written) writeWatchGrid(id, previous);
  };
}

export function placeNewWatchGroup(id: WindowId, listId: string, groupId: string, cell: number, before: string | null = null): void {
  const grid = readWatchGrid(id);
  const list = useWatchlistStore.getState().lists.find((l) => l.id === listId);
  if (followsListOrder(grid) || !list?.groups.some((group) => group.id === groupId)) return;
  writeWatchGrid(id, addGroupToCell(grid, groupIdsOf(list), groupId, cell, before));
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
  useSelectionStore.getState().showToast(group.name === "" ? `${toward(`칸 ${cell + 1}`)} 옮겼습니다` : `옮겼습니다: ${group.name} → 칸 ${cell + 1}`, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}
