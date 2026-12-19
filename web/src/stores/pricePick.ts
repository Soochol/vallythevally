import { useCallback } from "react";
import { create } from "zustand";
import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WindowId } from "../layout/kinds";
import { linkedWindowSymbol, useLayoutStore } from "./layout";
import { useSelectionStore } from "./selection";

export interface PriceRoute {
  readonly symbol: SymbolCode | null;
  readonly link: LinkColor | null;
}

export interface PricePick extends PriceRoute {
  readonly seq: number;
  readonly symbol: SymbolCode;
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

export function matchesPricePick(pick: PriceRoute, normalOrder: PriceRoute): boolean {
  return pick.symbol !== null && normalOrder.symbol !== null && pick.symbol === normalOrder.symbol && pick.link === normalOrder.link;
}

export type PricePublisher = (price: number) => void;

export function usePricePublisher(windowId: WindowId, code: SymbolCode, sourceKind: PricePick["sourceKind"]): PricePublisher | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const link = useLayoutStore((s) => s.layout.windows.find((w) => w.id === windowId)?.link ?? null);
  const reachesNormalOrder = useLayoutStore((s) => {
    const source = s.layout.windows.find((w) => w.id === windowId);
    if (!source) return false;
    const pick: PriceRoute = { symbol: code, link: source.link };
    return s.layout.windows.some((w) => w.kind === "normal_order" && matchesPricePick(pick, { symbol: linkedWindowSymbol(s.layout, w.id, activeCell, s.groupSymbols), link: w.link }));
  });
  const publish = useCallback((price: number) => {
    publishPricePick({ symbol: code, link, price, sourceKind });
  }, [code, link, sourceKind]);
  return reachesNormalOrder ? publish : null;
}
