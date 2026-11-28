import { create } from "zustand";
import { jumpBadgeEqual, type JumpBadgeState } from "../chart/jumpBadge";
import type { WindowId } from "../layout/kinds";

interface JumpBadgeStoreState {
  byCell: Readonly<Partial<Record<WindowId, JumpBadgeState>>>;
  setJumpBadge(cellId: WindowId, state: JumpBadgeState | null): void;
  clearJumpBadge(cellId: WindowId): void;
}

export const useJumpBadgeStore = create<JumpBadgeStoreState>()((set) => ({
  byCell: {},
  setJumpBadge: (cellId, state) =>
    set((current) => {
      const prev = current.byCell[cellId] ?? null;
      if (jumpBadgeEqual(prev, state)) return current;
      const next = { ...current.byCell };
      if (state === null) delete next[cellId];
      else next[cellId] = state;
      return { byCell: next };
    }),
  clearJumpBadge: (cellId) =>
    set((current) => {
      if (current.byCell[cellId] === undefined) return current;
      const next = { ...current.byCell };
      delete next[cellId];
      return { byCell: next };
    }),
}));

export function useJumpBadge(cellId: WindowId): JumpBadgeState | null {
  return useJumpBadgeStore((state) => state.byCell[cellId] ?? null);
}
