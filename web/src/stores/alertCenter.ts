import { create } from "zustand";
import { passVisitorGate } from "./visitorGate";

export type AlertCenterTab = "received" | "waiting";

export interface AlertCenterState {
  readonly open: boolean;
  readonly tab: AlertCenterTab;
  readonly expandedId: string | null;
  show(tab?: AlertCenterTab): void;
  showBroadcast(id: string): void;
  toggle(): void;
  close(): void;
  setTab(tab: AlertCenterTab): void;
  setExpanded(id: string | null): void;
}

export const useAlertCenterStore = create<AlertCenterState>()((set, get) => ({
  open: false,
  tab: "received",
  expandedId: null,
  show: (tab = "received") => {
    if (passVisitorGate("community")) set({ open: true, tab, expandedId: null });
  },
  showBroadcast: (id) => {
    if (passVisitorGate("community")) set({ open: true, tab: "received", expandedId: id });
  },
  toggle: () => (get().open ? get().close() : get().show()),
  close: () => set({ open: false, expandedId: null }),
  setTab: (tab) => set({ tab }),
  setExpanded: (expandedId) => set({ expandedId }),
}));
