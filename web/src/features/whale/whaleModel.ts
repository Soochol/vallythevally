import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { RECORDED_WHALE_MIN_WON, type WhaleMinWon } from "../../layout/windows/whaleThreshold";

export type WhaleRankSide = "buy" | "sell";
export type WhaleRankSort = "net" | "count";

export interface WhaleRankRow {
  readonly symbol: SymbolCode;
  readonly netWon: number;
  readonly dayWon: number;
  readonly buyCount: number;
  readonly sellCount: number;
  readonly lastAt: number;
}

export interface WhaleRankLens {
  readonly wonOf?: (symbol: SymbolCode) => number;
  readonly keeps?: (row: WhaleRankRow) => boolean;
}

export function whaleRankRow(summary: WhaleStockSummary, minWon: WhaleMinWon, wonOf?: WhaleRankLens["wonOf"]): WhaleRankRow | null {
  const totals = minWon === RECORDED_WHALE_MIN_WON ? summary : summary.tiers.find((tier) => tier.minWon === minWon);
  if (totals === undefined || totals.buyCount + totals.sellCount === 0) return null;
  const dayWon = totals.buyWon - totals.sellWon;
  return {
    symbol: summary.symbol,
    netWon: wonOf === undefined ? dayWon : wonOf(summary.symbol),
    dayWon,
    buyCount: totals.buyCount,
    sellCount: totals.sellCount,
    lastAt: totals.lastAt,
  };
}

export function rankWhales(
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  minWon: WhaleMinWon,
  side: WhaleRankSide,
  sort: WhaleRankSort,
  { wonOf, keeps }: WhaleRankLens = {},
): readonly WhaleRankRow[] {
  const direction = side === "buy" ? 1 : -1;
  const rows: WhaleRankRow[] = [];
  for (const summary of summaries.values()) {
    const row = whaleRankRow(summary, minWon, wonOf);
    if (row !== null && row.netWon * direction > 0 && (keeps === undefined || keeps(row))) rows.push(row);
  }
  const byNet = (a: WhaleRankRow, b: WhaleRankRow) => (b.netWon - a.netWon) * direction || b.lastAt - a.lastAt || a.symbol.localeCompare(b.symbol);
  const byCount = (a: WhaleRankRow, b: WhaleRankRow) => b.buyCount + b.sellCount - a.buyCount - a.sellCount || byNet(a, b);
  return rows.sort(sort === "net" ? byNet : byCount);
}

export function whaleRowsInOrder(
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  minWon: WhaleMinWon,
  order: readonly SymbolCode[],
  wonOf?: WhaleRankLens["wonOf"],
): readonly WhaleRankRow[] {
  return order.flatMap((symbol) => {
    const summary = summaries.get(symbol);
    const row = summary === undefined ? null : whaleRankRow(summary, minWon, wonOf);
    return row === null ? [] : [row];
  });
}

export function formatWhaleTime(unixSeconds: number, compact = false): string {
  const date = new Date(unixSeconds * 1000);
  const hh = String((date.getUTCHours() + 9) % 24).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  if (compact) return `${hh}:${mm}`;
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export interface WhaleDaySummary {
  readonly buyCount: number;
  readonly sellCount: number;
  readonly totalCount: number;
  readonly buyWon: number;
  readonly sellWon: number;
  readonly totalWon: number;
  readonly netWon: number;
  readonly buyPct: number;
  readonly lastPrice: number;
  readonly lastAt: number;
}

const serverSummaryCache = new WeakMap<WhaleStockSummary, WhaleDaySummary>();
const fallbackSummaryCache = new WeakMap<WhaleEvent, WhaleDaySummary>();
const EMPTY_DAY_SUMMARY: WhaleDaySummary = Object.freeze({
  buyCount: 0,
  sellCount: 0,
  totalCount: 0,
  buyWon: 0,
  sellWon: 0,
  totalWon: 0,
  netWon: 0,
  buyPct: 50,
  lastPrice: 0,
  lastAt: 0,
});

export function toWhaleDaySummary(
  summary: WhaleStockSummary | undefined,
  fallbackEvent?: WhaleEvent,
): WhaleDaySummary {
  if (summary) {
    const cached = serverSummaryCache.get(summary);
    if (cached) return cached;
    const totalCount = summary.buyCount + summary.sellCount;
    const totalWon = summary.buyWon + summary.sellWon;
    const buyPct = totalWon > 0 ? Math.round((summary.buyWon / totalWon) * 100) : 50;
    const computed: WhaleDaySummary = {
      buyCount: summary.buyCount,
      sellCount: summary.sellCount,
      totalCount,
      buyWon: summary.buyWon,
      sellWon: summary.sellWon,
      totalWon,
      netWon: summary.netWon,
      buyPct,
      lastPrice: summary.lastPrice,
      lastAt: summary.lastAt,
    };
    serverSummaryCache.set(summary, computed);
    return computed;
  }
  if (fallbackEvent) {
    const cached = fallbackSummaryCache.get(fallbackEvent);
    if (cached) return cached;
    const isBuy = fallbackEvent.side === "buy";
    const computed: WhaleDaySummary = {
      buyCount: isBuy ? 1 : 0,
      sellCount: isBuy ? 0 : 1,
      totalCount: 1,
      buyWon: isBuy ? fallbackEvent.amountWon : 0,
      sellWon: isBuy ? 0 : fallbackEvent.amountWon,
      totalWon: fallbackEvent.amountWon,
      netWon: isBuy ? fallbackEvent.amountWon : -fallbackEvent.amountWon,
      buyPct: isBuy ? 100 : 0,
      lastPrice: fallbackEvent.price,
      lastAt: fallbackEvent.at,
    };
    fallbackSummaryCache.set(fallbackEvent, computed);
    return computed;
  }
  return EMPTY_DAY_SUMMARY;
}

export function buildWhaleDaySummaries(
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  events: readonly WhaleEvent[],
): ReadonlyMap<SymbolCode, WhaleDaySummary> {
  const map = new Map<SymbolCode, WhaleDaySummary>();
  for (const [symbol, summary] of summaries) {
    map.set(symbol, toWhaleDaySummary(summary));
  }
  for (const ev of events) {
    if (!map.has(ev.symbol)) {
      map.set(ev.symbol, toWhaleDaySummary(undefined, ev));
    }
  }
  return map;
}
