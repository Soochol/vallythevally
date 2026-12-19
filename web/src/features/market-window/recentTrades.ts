import type { TapeView, TradeRow } from "../../feed/tradeTape";

export const scrollAction = (scrollTop: number): "hold" | "release" => (scrollTop > 0 ? "hold" : "release");

export function tradeRowsOf(view: TapeView): TradeRow[] {
  return view.entries.filter((entry): entry is TradeRow => entry.kind === "trade");
}
