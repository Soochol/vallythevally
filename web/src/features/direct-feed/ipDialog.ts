import { create } from "zustand";

interface IpDialogState {
  readonly open: boolean;
  show(): void;
  hide(): void;
}

export const useIpDialog = create<IpDialogState>()((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));
