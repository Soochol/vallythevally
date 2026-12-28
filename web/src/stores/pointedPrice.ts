import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WindowId } from "../layout/kinds";
import { createValueStore } from "../lib/valueStore";

export type PointedFrom = "chart" | "quotes";

export interface PointedPrice {
  readonly symbol: SymbolCode;
  readonly price: number;
  readonly sourceId: WindowId;
  readonly from: PointedFrom;
}

export const pointedPrice = createValueStore<PointedPrice | null>(null);

export function pointPrice(sourceId: WindowId, symbol: SymbolCode, price: number, from: PointedFrom): void {
  const now = pointedPrice.get();
  if (now !== null && now.sourceId === sourceId && now.symbol === symbol && now.price === price) return;
  pointedPrice.set({ sourceId, symbol, price, from });
}

export function clearPointedPrice(sourceId: WindowId): void {
  if (pointedPrice.get()?.sourceId === sourceId) pointedPrice.set(null);
}

export function priceFromOtherWindow(pointed: PointedPrice | null, windowId: WindowId, symbol: SymbolCode): number | null {
  return pointed !== null && pointed.symbol === symbol && pointed.sourceId !== windowId ? pointed.price : null;
}

export function priceFromQuotes(pointed: PointedPrice | null, symbol: SymbolCode): number | null {
  return pointed !== null && pointed.symbol === symbol && pointed.from === "quotes" ? pointed.price : null;
}
