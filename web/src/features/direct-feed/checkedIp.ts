import { create } from "zustand";

interface CheckedIpState {
  readonly ip: string | null;
  setIp(ip: string | null): void;
}

export const useCheckedIp = create<CheckedIpState>()((set) => ({ ip: null, setIp: (ip) => set({ ip }) }));
