import type { OrderBook } from "../../src/api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../src/api/generated/QuoteDepthPoint";
import type { Scenario } from "../harness";

export function emptyOrderBook(symbol: string): OrderBook {
  return {
    symbol,
    asks: [],
    bids: [],
    totalAskQuantity: 0,
    totalBidQuantity: 0,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

export function stubClosingDepth(scenario: Scenario, symbol: string, points: readonly QuoteDepthPoint[]): void {
  scenario.on(
    (url) => url.pathname === `/api/symbols/${symbol}/quote-depth` && url.searchParams.get("source") === "close" && url.searchParams.get("period") === "1m",
    () => ({
      body: {
        available: true,
        venue: "combined",
        source: "close",
        days: [],
        points,
      },
    }),
  );
}

export const closeAt = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);

export const closeDepthPoint = (clock: string, scale: number): QuoteDepthPoint => ({
  t: closeAt(clock),
  asks: [[70_100, 500 * scale], [70_200, 400 * scale]],
  bids: [[70_000, 600 * scale], [69_900, 300 * scale]],
});
