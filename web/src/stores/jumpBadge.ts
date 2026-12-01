import { create } from "zustand";
import { jumpBadgeEqual, type JumpBadgeState } from "../chart/jumpBadge";
import type { WindowId } from "../layout/kinds";

interface JumpBadgeStoreState {
  byCell: Readonly<Partial<Record<WindowId, JumpBadgeState>>>;
  calendarCellId: WindowId | null;
  setJumpBadge(cellId: WindowId, state: JumpBadgeState | null): void;
  clearJumpBadge(cellId: WindowId): void;
  openCalendar(cellId: WindowId): void;
  closeCalendar(): void;
  toggleCalendar(cellId: WindowId): void;
}

export const useJumpBadgeStore = create<JumpBadgeStoreState>()((set) => ({
  byCell: {},
  calendarCellId: null,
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
      const hasBadge = current.byCell[cellId] !== undefined;
      const hasCalendar = current.calendarCellId === cellId;
      if (!hasBadge && !hasCalendar) return current;
      const next = hasBadge ? { ...current.byCell } : current.byCell;
      if (hasBadge) delete (next as Partial<Record<WindowId, JumpBadgeState>>)[cellId];
      return {
        byCell: next,
        calendarCellId: hasCalendar ? null : current.calendarCellId,
      };
    }),
  openCalendar: (cellId) =>
    set((current) => (current.calendarCellId === cellId ? current : { calendarCellId: cellId })),
  closeCalendar: () =>
    set((current) => (current.calendarCellId === null ? current : { calendarCellId: null })),
  toggleCalendar: (cellId) =>
    set((current) => ({ calendarCellId: current.calendarCellId === cellId ? null : cellId })),
}));

export function useJumpBadge(cellId: WindowId): JumpBadgeState | null {
  return useJumpBadgeStore((state) => state.byCell[cellId] ?? null);
}

export function useJumpCalendarOpen(cellId: WindowId): boolean {
  return useJumpBadgeStore((state) => state.calendarCellId === cellId);
}
