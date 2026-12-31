import { create } from "zustand";
import type { ScreenerSignal } from "../api/generated/ScreenerSignal";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WindowId } from "../layout/kinds";
import { useMatchedDayStore } from "./matchedDay";

export interface CellSignals {
  readonly symbol: SymbolCode;
  readonly signals: readonly ScreenerSignal[];
  readonly anchored: boolean;
  readonly level?: number;
}

interface ScreenerSignalsState {
  readonly byCell: Readonly<Partial<Record<WindowId, CellSignals>>>;
  show(cellId: WindowId, value: CellSignals | null): void;
}

export const useScreenerSignalsStore = create<ScreenerSignalsState>()((set) => ({
  byCell: {},
  show: (cellId, value) =>
    set((current) => {
      if ((current.byCell[cellId] ?? null) === value) return current;
      const next = { ...current.byCell };
      if (value === null) delete next[cellId];
      else next[cellId] = value;
      return { byCell: next };
    }),
}));

useMatchedDayStore.subscribe((state, previous) => {
  const { byCell, show } = useScreenerSignalsStore.getState();
  for (const [cellId, held] of Object.entries(byCell) as [WindowId, CellSignals][]) {
    if (held.anchored && previous.byCell[cellId] !== undefined && state.byCell[cellId] === undefined) show(cellId, null);
  }
});
