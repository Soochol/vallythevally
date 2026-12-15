import type { QueryClient } from "@tanstack/react-query";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { clearCell, clearGrid, DEFAULT_TAPE_GRID, putSymbol, setCellVenue, TAPE_INDEX_NOTICE, type TapeCell, type TapeGrid } from "../../layout/windows/tapeMatrixConfig";
import { isStockCode } from "../../lib/symbol";
import { VENUE_LABEL } from "../../lib/venue";
import { useLayoutStore, type WindowState } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import type { SymbolDragPayload } from "../../stores/symbolDrag";

function tapeGridOf(windows: readonly WindowState[], id: WindowId | null): TapeGrid {
  const win = windows.find((w) => w.id === id);
  return win?.kind === "tape_matrix" ? (win.grid ?? DEFAULT_TAPE_GRID) : DEFAULT_TAPE_GRID;
}

export function readTapeGrid(id: WindowId): TapeGrid {
  return tapeGridOf(useLayoutStore.getState().layout.windows, id);
}

export function useTapeGrid(id: WindowId | null): TapeGrid {
  return useLayoutStore((s) => tapeGridOf(s.layout.windows, id));
}

export function writeTapeGrid(id: WindowId, grid: TapeGrid): void {
  useLayoutStore.getState().setWindowTapeMatrix(id, { grid });
}

export function tapeSymbolName(queryClient: QueryClient, code: SymbolCode): string {
  return queryClient.getQueryData<SymbolInfo>(["symbol", code])?.name ?? code;
}

function gridUndo(id: WindowId, previous: TapeGrid): ToastUndo {
  const { revision, layout } = useLayoutStore.getState();
  let used = false;
  const available = () => {
    const state = useLayoutStore.getState();
    return !used && state.layout.id === layout.id && state.revision === revision;
  };
  return {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      writeTapeGrid(id, previous);
    },
    subscribe: (listener) => useLayoutStore.subscribe(listener),
  };
}

function commitWithUndo(id: WindowId, previous: TapeGrid, next: TapeGrid, message: string): void {
  writeTapeGrid(id, next);
  useSelectionStore.getState().showToast(message, gridUndo(id, previous));
}

const venueChoiceLabel = (venue: Venue | undefined): string => (venue === undefined ? "앱 전체 따름" : VENUE_LABEL[venue]);

function putMessage(queryClient: QueryClient, index: number, before: TapeCell, after: TapeCell, name: string): string {
  const number = index + 1;
  if (before === null) return `${name}을(를) ${number}번 칸에 넣었습니다`;
  if (after !== null && before.symbol === after.symbol) return `${number}번 칸: ${name} 거래소 ${venueChoiceLabel(before.venue)} → ${venueChoiceLabel(after.venue)}`;
  return `${number}번 칸: ${tapeSymbolName(queryClient, before.symbol)} → ${name}`;
}

export interface TapePutResult {
  readonly replaced: boolean;
}

export function putTapeCell(
  queryClient: QueryClient,
  id: WindowId,
  index: number,
  symbol: { readonly code: SymbolCode; readonly name: string },
  venue?: Venue | null,
): TapePutResult | null {
  const previous = readTapeGrid(id);
  const next = putSymbol(previous, index, symbol.code, venue);
  if (next === previous) return null;
  const before = previous.cells[index] ?? null;
  const replaced = before !== null;
  commitWithUndo(id, previous, next, putMessage(queryClient, index, before, next.cells[index] ?? null, symbol.name));
  return { replaced };
}

export function clearTapeCell(queryClient: QueryClient, id: WindowId, index: number): void {
  const previous = readTapeGrid(id);
  const before = previous.cells[index] ?? null;
  if (before === null) return;
  commitWithUndo(id, previous, clearCell(previous, index), `${index + 1}번 칸에서 ${tapeSymbolName(queryClient, before.symbol)}을(를) 뺐습니다`);
}

export function clearAllTapeCells(id: WindowId): void {
  const previous = readTapeGrid(id);
  const count = previous.cells.filter((cell) => cell !== null).length;
  if (count === 0) return;
  commitWithUndo(id, previous, clearGrid(previous), `${count}종목을 모두 비웠습니다`);
}

export function chooseTapeCellVenue(id: WindowId, index: number, venue: Venue | null): void {
  const previous = readTapeGrid(id);
  const next = setCellVenue(previous, index, venue);
  if (next !== previous) writeTapeGrid(id, next);
}

export function dropOnTapeCell(queryClient: QueryClient, id: WindowId, index: number, payload: SymbolDragPayload): void {
  if (!isStockCode(payload.code)) {
    useSelectionStore.getState().showToast(TAPE_INDEX_NOTICE);
    return;
  }
  const venue = payload.cell === undefined ? undefined : (payload.cell.venue ?? null);
  putTapeCell(queryClient, id, index, { code: payload.code, name: payload.name }, venue);
}
