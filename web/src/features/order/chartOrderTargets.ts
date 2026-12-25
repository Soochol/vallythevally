import type { LinkColor } from "../../api/generated/LinkColor";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";

export interface ChartOrderTarget {
  readonly code: SymbolCode;
  readonly link: LinkColor | null;
  readonly accountRef: string | null;
  readonly accountText: string;
  blockAt(price: number): string | null;
  quantityAt(side: OrderSide, price: number): number;
  place(side: OrderSide, price: number): void;
}

export interface FoundOrderTarget {
  readonly windowId: WindowId;
  readonly target: ChartOrderTarget;
  readonly hasRivals: boolean;
}

const readers = new Map<WindowId, () => ChartOrderTarget>();

export function registerChartOrderTarget(windowId: WindowId, read: () => ChartOrderTarget): () => void {
  readers.set(windowId, read);
  return () => {
    if (readers.get(windowId) === read) readers.delete(windowId);
  };
}

export function chartOrderTarget(code: SymbolCode, link: LinkColor | null): FoundOrderTarget | null {
  const sameSymbol = [...readers].map(([windowId, read]) => ({ windowId, target: read() })).filter(({ target }) => target.code === code);
  const linked = link === null ? [] : sameSymbol.filter(({ target }) => target.link === link);
  const candidates = linked.length > 0 ? linked : sameSymbol;
  const first = candidates[0];
  return first === undefined ? null : { ...first, hasRivals: candidates.length > 1 };
}

export type ChartOrderOutcome = "placed" | "changed";

export function placeFromChart(shown: FoundOrderTarget, order: { readonly side: OrderSide; readonly price: number; readonly quantity: number }): ChartOrderOutcome {
  const now = readers.get(shown.windowId)?.();
  if (
    now === undefined ||
    now.code !== shown.target.code ||
    now.accountRef !== shown.target.accountRef ||
    now.blockAt(order.price) !== null ||
    now.quantityAt(order.side, order.price) !== order.quantity
  ) return "changed";
  now.place(order.side, order.price);
  return "placed";
}
