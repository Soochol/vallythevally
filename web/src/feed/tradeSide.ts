import type { FeedTrade } from "../api/generated/FeedTrade";

export type TradeSide = "buy" | "sell" | "none";

export function tradeSide(signedQuantity: number, unsided = false): TradeSide {
  if (unsided || signedQuantity === 0) return "none";
  return signedQuantity > 0 ? "buy" : "sell";
}

export const feedTradeSide = (trade: Pick<FeedTrade, "qty" | "unsided">): TradeSide => tradeSide(trade.qty, trade.unsided);
