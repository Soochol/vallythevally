import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

export type CustomCodeTarget =
  | { kind: "new"; cellId: WindowId }
  | { kind: "mine"; indicatorId: string; configId: string | null; cellId: WindowId }
  | { kind: "builtin"; configId: string; cellId: WindowId };

export const useCustomIndicatorPanel = create<{
  target: CustomCodeTarget | null;
  openCode(target: CustomCodeTarget): void;
  close(): void;
}>()((set) => ({
  target: null,
  openCode: (target) => set({ target }),
  close: () => set({ target: null }),
}));
