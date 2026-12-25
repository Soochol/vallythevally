import type { WindowId } from "../../layout/kinds";
import {
  assignCellSlot,
  DEFAULT_WATCH_GRID,
  resizeWatchGridSlots,
  resolveCellSlots,
  watchCellCount,
  type WatchGrid,
} from "../../layout/windows/watchGrid";
import { currentWatchMinWidth, useLayoutStore, type WindowState } from "../../stores/layout";
import { undoUntilLayoutChanges } from "../../stores/layoutUndo";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { widenWatchWindow } from "../workspace/canvasCommands";
import { partner } from "../../lib/josa";

function gridOfWindow(windows: readonly WindowState[], id: WindowId): WatchGrid {
  const window = windows.find((w) => w.id === id);
  return window?.kind === "watchlist" ? (window.grid ?? DEFAULT_WATCH_GRID) : DEFAULT_WATCH_GRID;
}

const readWatchGrid = (id: WindowId): WatchGrid => gridOfWindow(useLayoutStore.getState().layout.windows, id);

const writeWatchGrid = (id: WindowId, grid: WatchGrid): void => useLayoutStore.getState().setWindowWatchGrid(id, grid);

export const useWatchGrid = (id: WindowId): WatchGrid => useLayoutStore((s) => gridOfWindow(s.layout.windows, id));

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
    ? `칸 ${partner(String(cell + 1))} 칸 ${other + 1}의 자리를 바꿨습니다`
    : `칸 ${cell + 1}에 ${name} 목록을 놓았습니다`;
  useSelectionStore.getState().showToast(text, undoUntilLayoutChanges(() => writeWatchGrid(id, previous)));
}

export function resizeWatchSlots(id: WindowId, cols: number, rows: number, knownIds: readonly string[]): void {
  const previous = readWatchGrid(id);
  const next = resizeWatchGridSlots(previous, cols, rows, knownIds);
  const prevMinW = currentWatchMinWidth(previous) ?? 0;
  const nextMinW = currentWatchMinWidth(next) ?? 0;
  writeWatchGrid(id, next);
  if (nextMinW > prevMinW) widenWatchWindow(id);
}
