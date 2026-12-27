import type { Quote } from "../../api/generated/Quote";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { tradedQuoteOf, type WatchQuote } from "../../stores/quoteBook";
import type { VenueLastTrade } from "./useVenueLastTrade";

export interface CellPriceSources {
  readonly venue: Venue;
  readonly followed: WatchQuote | null;
  readonly lastTrade: VenueLastTrade | null;
  readonly feed: { readonly lastPrice: number | null; readonly lastPriceAt: UnixSeconds | null; readonly previousClose: number | null };
  readonly expected: Quote | null;
}

export interface CellPrice {
  readonly lastPrice: number | null;
  readonly prevClose: number | null;
  readonly headPrice: number | null;
  readonly headRate: number | null;
  readonly expectedQuote: Quote | null;
  readonly expectedBase: number | null;
}

export function rateOf(price: number, prevClose: number | null): number | null {
  if (prevClose === null || prevClose <= 0) return null;
  return ((price - prevClose) / prevClose) * 100;
}

const previousCloseOf = (quote: Quote): number | null => (quote.price - quote.change > 0 ? quote.price - quote.change : null);

const at = (quote: Quote | undefined, venue: Venue): Quote | null => (quote !== undefined && (quote.venue === null || quote.venue === venue) ? quote : null);

export function cellPriceOf({ venue, followed, lastTrade, feed, expected }: CellPriceSources): CellPrice {
  const traded = followed === null ? null : at(tradedQuoteOf(followed), venue);
  const followedExpected = isExpectedQuote(followed?.quote) ? at(followed?.quote, venue) : null;
  const expectedQuote = followedExpected ?? expected;
  const tradedPrevClose = lastTrade !== null && feed.lastPriceAt === lastTrade.t ? lastTrade.previousClose : null;
  const prevClose = (traded === null ? null : previousCloseOf(traded)) ?? tradedPrevClose ?? feed.previousClose;
  const lastPrice = traded?.price ?? feed.lastPrice;
  const lastRate = traded !== null ? traded.changeRate : lastPrice !== null ? rateOf(lastPrice, prevClose) : null;
  return {
    lastPrice,
    prevClose,
    headPrice: expectedQuote?.price ?? lastPrice,
    headRate: expectedQuote?.changeRate ?? lastRate,
    expectedQuote,
    expectedBase: expectedQuote === null ? prevClose : expectedQuote.price - expectedQuote.change,
  };
}
