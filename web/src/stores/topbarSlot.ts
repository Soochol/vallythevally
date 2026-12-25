import { create } from "zustand";

interface TopbarSlotState {
  readonly slot: HTMLElement | null;
  readonly attach: (slot: HTMLElement | null) => void;
}

export const useTopbarSlotStore = create<TopbarSlotState>()((set) => ({
  slot: null,
  attach: (slot) => set({ slot }),
}));
