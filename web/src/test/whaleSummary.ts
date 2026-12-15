import type { WhaleEvent } from "../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../api/generated/WhaleStockSummary";
import type { WhaleSummaryRow } from "../api/generated/contract/WhaleSummaryRow";
import { RECORDED_WHALE_MIN_WON, WHALE_THRESHOLDS } from "../layout/windows/whaleThreshold";

export interface SampleWhaleTrade {
  readonly at: number;
  readonly signedWon: number;
}

const total = (wons: readonly number[]): number => wons.reduce((sum, won) => sum + won, 0);

function totalsOf(trades: readonly SampleWhaleTrade[]) {
  const buys = trades.filter((trade) => trade.signedWon > 0).map((trade) => trade.signedWon);
  const sells = trades.filter((trade) => trade.signedWon < 0).map((trade) => -trade.signedWon);
  return {
    buyCount: buys.length,
    sellCount: sells.length,
    buyWon: total(buys),
    sellWon: total(sells),
    lastAt: Math.max(...trades.map((trade) => trade.at)),
  };
}

export function whaleSummaryRowOf(code: string, trades: readonly SampleWhaleTrade[]): WhaleSummaryRow {
  return {
    code,
    ...totalsOf(trades),
    maxBuyWon: Math.max(0, ...trades.map((trade) => trade.signedWon)),
    maxSellWon: Math.max(0, ...trades.map((trade) => -trade.signedWon)),
    lastPrice: 10_000,
    tiers: WHALE_THRESHOLDS.flatMap(({ minWon }) => {
      const reached = trades.filter((trade) => Math.abs(trade.signedWon) >= minWon);
      return minWon === RECORDED_WHALE_MIN_WON || reached.length === 0 ? [] : [{ minWon, ...totalsOf(reached) }];
    }),
  };
}

export function whaleSummaryOf(symbol: string, trades: readonly SampleWhaleTrade[]): WhaleStockSummary {
  const { code, ...row } = whaleSummaryRowOf(symbol, trades);
  return { symbol: code, ...row, netWon: row.buyWon - row.sellWon };
}

export function whaleEventOf(id: number, symbol: string, { at, signedWon }: SampleWhaleTrade): WhaleEvent {
  const amountWon = Math.abs(signedWon);
  return { id, at, symbol, side: signedWon > 0 ? "buy" : "sell", price: 10_000, quantity: Math.floor(amountWon / 10_000), amountWon };
}

export function whaleSampleOf(tradesBySymbol: Readonly<Record<string, readonly SampleWhaleTrade[]>>): {
  readonly events: WhaleEvent[];
  readonly summaries: WhaleStockSummary[];
} {
  const trades = Object.entries(tradesBySymbol).flatMap(([symbol, list]) => list.map((trade) => ({ symbol, trade })));
  const oldestFirst = trades.sort((a, b) => a.trade.at - b.trade.at);
  return {
    events: oldestFirst.map(({ symbol, trade }, index) => whaleEventOf(index + 1, symbol, trade)).reverse(),
    summaries: Object.entries(tradesBySymbol).map(([symbol, list]) => whaleSummaryOf(symbol, list)),
  };
}
