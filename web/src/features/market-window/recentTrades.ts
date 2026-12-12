import type { Venue } from "../../api/generated/Venue";
import { type TapeState, type TradeRow, visibleEntries } from "../../feed/tradeTape";

export const scrollAction = (scrollTop: number): "hold" | "release" => (scrollTop > 0 ? "hold" : "release");

export function tradeRows(state: TapeState, venue: Venue): TradeRow[] {
  return visibleEntries(state, venue, 0).entries.filter((entry): entry is TradeRow => entry.kind === "trade");
}
