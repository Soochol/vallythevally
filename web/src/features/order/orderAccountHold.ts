import { create } from "zustand";
import { useUiStore } from "../../stores/ui";

interface OrderAccountHoldState {
  readonly heldFallbackFor: string | null;
  hold(saved: string): void;
  release(): void;
}

export const useOrderAccountHold = create<OrderAccountHoldState>()((set) => ({
  heldFallbackFor: null,
  hold: (saved) => set({ heldFallbackFor: saved }),
  release: () => set({ heldFallbackFor: null }),
}));

export const releaseOrderAccountHold = (): void => useOrderAccountHold.getState().release();

useUiStore.subscribe((state, previous) => {
  if (state.prefs.orderSettings.account !== previous.prefs.orderSettings.account) releaseOrderAccountHold();
});
