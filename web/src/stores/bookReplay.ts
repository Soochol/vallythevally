import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { BarInterval, PointedBar } from "../chart/crosshairSync";
import { isIntraday } from "../chart/time";
import type { WindowId } from "../layout/kinds";

export interface PointedReplay {
  readonly symbol: SymbolCode;
  readonly bar: BarInterval;
  readonly close: number | null;
}

export interface HoveredReplay {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly bar: BarInterval;
  readonly close: number | null;
}

interface BookReplayStore {
  readonly pointed: PointedReplay | null;
  readonly pointedCellId: WindowId | null;
  readonly hovered: HoveredReplay | null;
  point(symbol: SymbolCode, bar: PointedBar, close?: number | null, cellId?: WindowId | null): void;
  setHovered(hovered: HoveredReplay | null): void;
  clearHovered(cellId?: WindowId): void;
  clear(): void;
}

export const sameBar = (a: BarInterval, b: BarInterval): boolean =>
  a.start === b.start && a.end === b.end && a.period === b.period;

export const useBookReplayStore = create<BookReplayStore>()((set) => ({
  pointed: null,
  pointedCellId: null,
  hovered: null,
  point: (symbol, bar, close = null, cellId) => {
    if (bar === null) return;
    if (!isIntraday(bar.period)) {
      set((state) => (state.pointed === null && state.pointedCellId === null ? state : { pointed: null, pointedCellId: null }));
      return;
    }
    set((state) => {
      const nextCellId = cellId !== undefined ? cellId : state.pointedCellId;
      if (
        state.pointed !== null
        && state.pointed.symbol === symbol
        && state.pointed.close === close
        && sameBar(state.pointed.bar, bar)
        && state.pointedCellId === nextCellId
      ) {
        return state;
      }
      return { pointed: { symbol, bar, close }, pointedCellId: nextCellId };
    });
  },
  setHovered: (hovered) => {
    if (hovered !== null && !isIntraday(hovered.bar.period)) {
      set((state) => (state.hovered === null ? state : { hovered: null }));
      return;
    }
    set((state) => {
      if (state.hovered === null && hovered === null) return state;
      if (
        state.hovered !== null
        && hovered !== null
        && state.hovered.cellId === hovered.cellId
        && state.hovered.symbol === hovered.symbol
        && state.hovered.close === hovered.close
        && sameBar(state.hovered.bar, hovered.bar)
      ) {
        return state;
      }
      return { hovered };
    });
  },
  clearHovered: (cellId) => {
    set((state) => {
      if (state.hovered === null) return state;
      if (cellId !== undefined && state.hovered.cellId !== cellId) return state;
      return { hovered: null };
    });
  },
  clear: () =>
    set((state) =>
      state.pointed === null && state.pointedCellId === null && state.hovered === null
        ? state
        : { pointed: null, pointedCellId: null, hovered: null },
    ),
}));
