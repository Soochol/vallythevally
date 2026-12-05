import { create } from "zustand";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Outage } from "./upstreamOutage";

interface OutageState {
  outage: Outage | null;
  recoveries: number;
  reportOutage(now: UnixSeconds, retryAt: UnixSeconds | null, saved?: boolean): void;
  clearOutage(): void;
  dismissOutage(): void;
  noteRecovery(): void;
}

export const useOutageStore = create<OutageState>()((set) => ({
  outage: null,
  recoveries: 0,
  reportOutage: (now, retryAt, saved = false) =>
    set((s) => {
      if (s.outage === null) return { outage: { since: now, retryAt, saved, dismissed: false } };
      const nextSaved = s.outage.saved || saved;
      return s.outage.retryAt === retryAt && s.outage.saved === nextSaved ? s : { outage: { ...s.outage, retryAt, saved: nextSaved } };
    }),
  clearOutage: () => set((s) => (s.outage === null ? s : { outage: null })),
  dismissOutage: () => set((s) => (s.outage === null || s.outage.dismissed ? s : { outage: { ...s.outage, dismissed: true } })),
  noteRecovery: () => set((s) => ({ recoveries: s.recoveries + 1 })),
}));
