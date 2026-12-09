import type { LadderQuotes } from "../market-window/ladder";
import type { BestQuotes } from "./dragView";

const prices = (levels: LadderQuotes["asks"]): number[] => levels.map((level) => level.price).filter((price) => price > 0);

export function bestQuotes(quotes: LadderQuotes | null): BestQuotes {
  const asks = quotes === null ? [] : prices(quotes.asks);
  const bids = quotes === null ? [] : prices(quotes.bids);
  return { ask: asks.length > 0 ? Math.min(...asks) : null, bid: bids.length > 0 ? Math.max(...bids) : null };
}
