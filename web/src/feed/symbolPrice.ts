import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { type ExpectedPrice, expectedPriceOf, keptPreviousClose, newerExpected } from "../lib/expectedQuote";
import type { HubEvent, StreamRef } from "./protocol";

type LinkState = "waiting" | "live" | "lost" | "refused";

export interface SymbolPrice {
  readonly trade: QuoteState | null;
  readonly expected: ExpectedPrice | null;
  readonly tradeLink: LinkState;
  readonly expectedLink: LinkState;
}

export const NO_SYMBOL_PRICE: SymbolPrice = { trade: null, expected: null, tradeLink: "waiting", expectedLink: "waiting" };

export const supersedes = (next: QuoteState, shown: QuoteState | null): boolean =>
  next.price > 0 && (shown === null || next.atMs > shown.atMs || (next.atMs === shown.atMs && next.volume >= shown.volume));

export const isDown = (link: LinkState): boolean => link === "lost" || link === "refused";

export const shownExpected = ({ expected, tradeLink, expectedLink }: SymbolPrice): ExpectedPrice | null => (isDown(tradeLink) || isDown(expectedLink) ? null : expected);

export function symbolPriceStreams(symbol: SymbolCode, venue: Venue): { readonly trade: StreamRef; readonly expected: StreamRef | null } {
  return {
    trade: { channel: "quote", venue, symbol },
    expected: venue === "nxt" ? null : { channel: "expected", venue: "combined", symbol },
  };
}

function linkAfter(event: HubEvent): LinkState {
  if (event.type === "rejected") return "refused";
  return event.type === "link" && !event.live ? "lost" : "live";
}

export function afterTradeEvent(price: SymbolPrice, event: HubEvent, venue: Venue): SymbolPrice {
  const tradeLink = linkAfter(event);
  if (isDown(tradeLink)) return { ...price, tradeLink, expected: null };
  const live: SymbolPrice = price.tradeLink === tradeLink ? price : { ...price, tradeLink };
  if (event.type !== "frame" || event.frame.body.channel !== "quote" || event.frame.venue !== venue) return live;
  const next = event.frame.body.data;
  return supersedes(next, price.trade) ? { ...live, trade: { ...next, previousClose: keptPreviousClose(next, price.trade) } } : live;
}

export function afterExpectedEvent(price: SymbolPrice, event: HubEvent): SymbolPrice {
  const expectedLink = linkAfter(event);
  if (isDown(expectedLink)) return { ...price, expectedLink, expected: null };
  const live: SymbolPrice = price.expectedLink === expectedLink ? price : { ...price, expectedLink };
  if (event.type !== "frame" || event.frame.body.channel !== "expected") return live;
  const next = expectedPriceOf(event.frame.body.data);
  return next === null ? live : { ...live, expected: newerExpected(next, price.expected) };
}
