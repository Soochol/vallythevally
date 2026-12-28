import { create } from "zustand";
import { passVisitorGate } from "./visitorGate";

export interface AlertCenterState {
  readonly open: boolean;
  readonly expandedId: string | null;
  showBroadcast(id: string): void;
  toggle(): void;
  close(): void;
  setExpanded(id: string | null): void;
}

export const useAlertCenterStore = create<AlertCenterState>()((set, get) => ({
  open: false,
  expandedId: null,
  showBroadcast: (id) => {
    if (passVisitorGate("community")) set({ open: true, expandedId: id });
  },
  toggle: () => (get().open ? get().close() : set({ open: true, expandedId: null })),
  close: () => set({ open: false, expandedId: null }),
  setExpanded: (expandedId) => set({ expandedId }),
}));
