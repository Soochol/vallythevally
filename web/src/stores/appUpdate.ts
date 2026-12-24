import { create } from "zustand";

export type AppUpdateReason = "feed" | "screen";

interface AppUpdateState {
  readonly reason: AppUpdateReason | null;
  note(reason: AppUpdateReason): void;
}

export const useAppUpdateStore = create<AppUpdateState>()((set) => ({
  reason: null,
  note: (reason) => set((state) => (state.reason === "feed" || state.reason === reason ? state : { reason })),
}));
