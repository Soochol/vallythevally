import { create } from "zustand";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Outage } from "./upstreamOutage";

interface OutageState {
  outage: Outage | null;
  recoveries: number;
  reportOutage(now: UnixSeconds, retryAt: UnixSeconds | null, saved?: boolean): void;
  clearOutage(): void;
  noteServed(): void;
  dismissOutage(): void;
  noteRecovery(): void;
}

export const useOutageStore = create<OutageState>()((set) => ({
  outage: null,
  recoveries: 0,
  reportOutage: (now, retryAt, saved = false) =>
    set((s) => {
      if (s.outage === null) return { outage: { since: now, reportedAt: now, retryAt, saved, dismissed: false } };
      return { outage: { ...s.outage, reportedAt: now, retryAt, saved: s.outage.saved || saved } };
    }),
  clearOutage: () => set((s) => (s.outage === null ? s : { outage: null })),
  noteServed: () => set((s) => (s.outage === null || s.outage.saved ? s : { outage: null })),
  dismissOutage: () => set((s) => (s.outage === null || s.outage.dismissed ? s : { outage: { ...s.outage, dismissed: true } })),
  noteRecovery: () => set((s) => ({ recoveries: s.recoveries + 1 })),
}));
