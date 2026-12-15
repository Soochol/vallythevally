import type { QueryClient } from "@tanstack/react-query";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { WindowId } from "../../layout/kinds";
import { firstEmptyCell, type TapeGrid } from "../../layout/windows/tapeMatrixConfig";
import { activeWindowId } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";
import type { TapeCellTarget } from "../../stores/selection";
import { putTapeCell, readTapeGrid } from "./tapeGridActions";

export function activeTapeMatrixWindow(): WindowId | null {
  const id = activeWindowId();
  if (id === null) return null;
  return useLayoutStore.getState().layout.windows.some((w) => w.id === id && w.kind === "tape_matrix") ? id : null;
}

export function tapeCellSearchTarget(id: WindowId): TapeCellTarget {
  const grid = readTapeGrid(id);
  const focused = document.activeElement instanceof Element ? document.activeElement.closest<HTMLElement>("[data-tape-cell]") : null;
  const focusedIndex = focused !== null && focused.dataset.tapeWindow === id ? Number(focused.dataset.tapeCell) : null;
  if (focusedIndex !== null && Number.isInteger(focusedIndex) && focusedIndex >= 0 && focusedIndex < grid.cols * grid.rows) {
    return { windowId: id, index: focusedIndex };
  }
  return { windowId: id, index: firstEmptyCell(grid) ?? 0 };
}

const HELD_CELLS_SHOWN = 3;

export function heldCellsLabel(grid: TapeGrid, code: SymbolCode): string | null {
  const visible = grid.cols * grid.rows;
  const numbers: number[] = [];
  for (let index = 0; index < visible; index += 1) if (grid.cells[index]?.symbol === code) numbers.push(index + 1);
  if (numbers.length === 0) return null;
  const rest = numbers.length - HELD_CELLS_SHOWN;
  return `${numbers.slice(0, HELD_CELLS_SHOWN).join("·")}번${rest > 0 ? ` 외 ${rest}` : ""} 칸에 있음`;
}

export function putFromTapeCellSearch(queryClient: QueryClient, target: TapeCellTarget, info: SymbolInfo): number | null {
  const wasEmpty = !readTapeGrid(target.windowId).cells[target.index];
  putTapeCell(queryClient, target.windowId, target.index, { code: info.code, name: info.name });
  if (!wasEmpty) return null;
  return firstEmptyCell(readTapeGrid(target.windowId), target.index);
}

export function focusTapeCell(target: TapeCellTarget): void {
  queueMicrotask(() => {
    document.querySelector<HTMLElement>(`[data-tape-window="${CSS.escape(target.windowId)}"][data-tape-cell="${target.index}"]`)?.focus();
  });
}
