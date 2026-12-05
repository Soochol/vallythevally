import { create } from "zustand";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Outage } from "./upstreamOutage";

interface OutageState {
  outage: Outage | null;
  reportOutage(now: UnixSeconds, retryAt: UnixSeconds | null): void;
  clearOutage(): void;
  dismissOutage(): void;
}

export const useOutageStore = create<OutageState>()((set) => ({
  outage: null,
  reportOutage: (now, retryAt) =>
    set((s) => {
      if (s.outage === null) return { outage: { since: now, retryAt, dismissed: false } };
      return s.outage.retryAt === retryAt ? s : { outage: { ...s.outage, retryAt } };
    }),
  clearOutage: () => set((s) => (s.outage === null ? s : { outage: null })),
  dismissOutage: () => set((s) => (s.outage === null || s.outage.dismissed ? s : { outage: { ...s.outage, dismissed: true } })),
}));
