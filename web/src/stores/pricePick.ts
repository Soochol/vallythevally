import { create } from "zustand";
import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WindowId } from "../layout/kinds";
import { linkedWindowSymbol, useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";

export interface PricePick {
  readonly seq: number;
  readonly symbol: SymbolCode;
  readonly link: LinkColor | null;
  readonly price: number;
  readonly sourceKind: "book" | "order";
}

interface PricePickState {
  readonly lastPick: PricePick | null;
  readonly seq: number;
  publish(input: Omit<PricePick, "seq">): void;
  clear(): void;
}

export const usePricePickStore = create<PricePickState>()((set) => ({
  lastPick: null,
  seq: 0,
  publish: (input) =>
    set((state) => {
      const nextSeq = state.seq + 1;
      return { seq: nextSeq, lastPick: { ...input, seq: nextSeq } };
    }),
  clear: () => set({ lastPick: null }),
}));

export function publishPricePick(input: Omit<PricePick, "seq">): void {
  usePricePickStore.getState().publish(input);
}

export function matchesPricePick(
  pick: PricePick | null,
  windowLink: LinkColor | null,
  windowSymbol: SymbolCode | null,
): boolean {
  if (pick === null || windowSymbol === null) return false;
  return pick.symbol === windowSymbol && pick.link === windowLink;
}

export function useHasMatchingNormalOrder(windowId: WindowId, code: SymbolCode): boolean {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => {
    const source = s.layout.windows.find((w) => w.id === windowId);
    if (!source) return false;
    return s.layout.windows.some((w) => {
      if (w.kind !== "normal_order" || w.link !== source.link) return false;
      return linkedWindowSymbol(s.layout, w.id, activeCell, s.groupSymbols) === code;
    });
  });
}
