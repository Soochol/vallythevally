import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { WindowId } from "../layout/kinds";

interface MatchedDayStoreState {
  byCell: Readonly<Partial<Record<WindowId, KstDate>>>;
  setMatchedDay(cellId: WindowId, date: KstDate | null): void;
  clearMatchedDay(cellId: WindowId): void;
}

export const useMatchedDayStore = create<MatchedDayStoreState>()((set) => ({
  byCell: {},
  setMatchedDay: (cellId, date) =>
    set((current) => {
      const prev = current.byCell[cellId] ?? null;
      if (prev === date) return current;
      const next = { ...current.byCell };
      if (date === null) delete next[cellId];
      else next[cellId] = date;
      return { byCell: next };
    }),
  clearMatchedDay: (cellId) =>
    set((current) => {
      if (current.byCell[cellId] === undefined) return current;
      const next = { ...current.byCell };
      delete next[cellId];
      return { byCell: next };
    }),
}));

export function useMatchedDay(cellId: WindowId): KstDate | null {
  return useMatchedDayStore((state) => state.byCell[cellId] ?? null);
}
