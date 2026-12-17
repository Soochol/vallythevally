import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

interface IndexSettingsPanelState {
  readonly openWindowId: WindowId | null;
  open(id: WindowId): void;
  close(id: WindowId): void;
  toggle(id: WindowId): void;
}

export const useIndexSettingsPanel = create<IndexSettingsPanelState>()((set) => ({
  openWindowId: null,
  open: (id) => set({ openWindowId: id }),
  close: (id) => set((state) => (state.openWindowId === id ? { openWindowId: null } : state)),
  toggle: (id) => set((state) => ({ openWindowId: state.openWindowId === id ? null : id })),
}));

export function useIndexSettingsOpen(id: WindowId): boolean {
  return useIndexSettingsPanel((state) => state.openWindowId === id);
}
