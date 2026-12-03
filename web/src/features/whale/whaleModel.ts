import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleSide } from "../../api/generated/WhaleSide";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";

export type WhaleSideFilter = "all" | WhaleSide;
export type WhaleSort = "latest" | "net" | "count" | "total";

export interface WhalePreset {
  readonly key: string;
  readonly label: string;
  readonly minWon: number;
}

export const WHALE_MIN_PRESETS: readonly WhalePreset[] = Object.freeze([
  { key: "10m", label: "1천", minWon: 10_000_000 },
  { key: "30m", label: "3천", minWon: 30_000_000 },
  { key: "50m", label: "5천", minWon: 50_000_000 },
  { key: "100m", label: "1억", minWon: 100_000_000 },
  { key: "300m", label: "3억", minWon: 300_000_000 },
  { key: "500m", label: "5억+", minWon: 500_000_000 },
]);

export const DEFAULT_WHALE_MIN_WON = 100_000_000;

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

export interface WhaleTableColumns {
  readonly compactTime: boolean;
  readonly timeWidth: number;
  readonly priceWidth: number;
  readonly amountWidth: number;
  readonly netWidth: number;
  readonly countWidth: number;
  readonly pinWidth: number;
  readonly showPrice: boolean;
  readonly showCount: boolean;
}

export interface WhaleFilterOptions {
  readonly minWon: number;
  readonly side: WhaleSideFilter;
  readonly query: string;
  readonly focusedSymbol: SymbolCode | null;
  readonly nameOf: (code: SymbolCode) => string;
  readonly matchedQueryCodes?: ReadonlySet<SymbolCode>;
}

export interface WhaleRankOptions {
  readonly minWon?: number;
  readonly side?: WhaleSideFilter;
  readonly query?: string;
  readonly nameOf?: (code: SymbolCode) => string;
  readonly matchedQueryCodes?: ReadonlySet<SymbolCode>;
  readonly clearedAfterAt?: number | null;
  readonly summaryBySymbol?: ReadonlyMap<SymbolCode, WhaleDaySummary>;
}

export interface WhaleClearCutoff {
  readonly at: number;
  readonly epoch: number;
  readonly idsAtCutoff: ReadonlySet<number>;
}

export function fitWhaleTableColumns(width: number): WhaleTableColumns {
  const compactTime = width < WINDOW_WIDTH_STEPS.W2;
  const timeWidth = compactTime ? 44 : 62;
  const showPrice = width >= 420;
  const showCount = width >= WINDOW_WIDTH_STEPS.W3;
  return {
    compactTime,
    timeWidth,
    priceWidth: 66,
    amountWidth: 78,
    netWidth: 92,
    countWidth: 56,
    pinWidth: 24,
    showPrice,
    showCount,
  };
}

export function formatWhaleTime(unixSeconds: number, compact = false): string {
  const date = new Date(unixSeconds * 1000);
  const hh = String((date.getUTCHours() + 9) % 24).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  if (compact) return `${hh}:${mm}`;
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function createWhaleClearCutoff(
  events: readonly WhaleEvent[],
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  epoch: number,
): WhaleClearCutoff | null {
  let maxAt = -1;
  for (const ev of events) {
    if (ev.at > maxAt) maxAt = ev.at;
  }
  for (const summary of summaries.values()) {
    if (summary.lastAt > maxAt) maxAt = summary.lastAt;
  }
  if (maxAt < 0) return null;
  const idsAtCutoff = new Set<number>();
  for (const ev of events) {
    if (ev.at === maxAt) idsAtCutoff.add(ev.id);
  }
  return { at: maxAt, epoch, idsAtCutoff };
}

export function isWhaleEventAfterCutoff(
  ev: WhaleEvent,
  epoch: number,
  cutoff: WhaleClearCutoff | null,
): boolean {
  if (cutoff === null) return true;
  if (ev.at > cutoff.at) return true;
  if (ev.at < cutoff.at) return false;
  return epoch === cutoff.epoch && !cutoff.idsAtCutoff.has(ev.id);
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

export function filterWhaleEvents(
  events: readonly WhaleEvent[],
  options: WhaleFilterOptions,
): WhaleEvent[] {
  const query = options.query.trim().toLowerCase();
  return events.filter((ev) => {
    if (ev.amountWon < options.minWon) return false;
    if (options.side !== "all" && ev.side !== options.side) return false;
    if (options.focusedSymbol !== null && ev.symbol !== options.focusedSymbol) return false;
    if (!query) return true;
    if (options.matchedQueryCodes?.has(ev.symbol)) return true;
    return ev.symbol.toLowerCase().includes(query) || options.nameOf(ev.symbol).toLowerCase().includes(query);
  });
}

function resolveSyntheticSide(summary: WhaleStockSummary, side: WhaleSideFilter, minWon: number): WhaleSide {
  if (side !== "all") return side;
  const buyQualifies = summary.maxBuyWon >= minWon;
  const sellQualifies = summary.maxSellWon >= minWon;
  if (buyQualifies && !sellQualifies) return "buy";
  if (sellQualifies && !buyQualifies) return "sell";
  return summary.netWon >= 0 && summary.buyCount > 0 ? "buy" : "sell";
}

export function selectWhaleRows(
  filtered: readonly WhaleEvent[],
  sort: WhaleSort,
  focusedSymbol: SymbolCode | null,
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  rankOptions?: WhaleRankOptions,
): readonly WhaleEvent[] {
  if (sort === "latest" || focusedSymbol !== null) return filtered;
  const latestBySymbol = new Map<SymbolCode, WhaleEvent>();
  for (const ev of filtered) {
    const prev = latestBySymbol.get(ev.symbol);
    if (!prev || ev.at > prev.at || (ev.at === prev.at && ev.id > prev.id)) {
      latestBySymbol.set(ev.symbol, ev);
    }
  }

  const minWon = rankOptions?.minWon ?? 0;
  const side = rankOptions?.side ?? "all";
  const query = (rankOptions?.query ?? "").trim().toLowerCase();
  const nameOf = rankOptions?.nameOf ?? ((code: SymbolCode) => code);
  const matchedQueryCodes = rankOptions?.matchedQueryCodes;
  const clearedAfterAt = rankOptions?.clearedAfterAt ?? null;

  if (clearedAfterAt === null) {
    for (const summary of summaries.values()) {
      if (latestBySymbol.has(summary.symbol)) continue;
      if (summary.buyCount + summary.sellCount === 0) continue;
      if (side === "buy" && summary.buyCount === 0) continue;
      if (side === "sell" && summary.sellCount === 0) continue;
      const maxSingleWon = side === "buy"
        ? summary.maxBuyWon
        : side === "sell"
          ? summary.maxSellWon
          : Math.max(summary.maxBuyWon, summary.maxSellWon);
      if (maxSingleWon < minWon) continue;
      if (
        query
        && !matchedQueryCodes?.has(summary.symbol)
        && !summary.symbol.toLowerCase().includes(query)
        && !nameOf(summary.symbol).toLowerCase().includes(query)
      ) {
        continue;
      }
      latestBySymbol.set(summary.symbol, {
        id: 0,
        at: summary.lastAt,
        symbol: summary.symbol,
        side: resolveSyntheticSide(summary, side, minWon),
        price: summary.lastPrice,
        quantity: 0,
        amountWon: 0,
      });
    }
  }

  const rows = Array.from(latestBySymbol.values());
  const summaryMap = rankOptions?.summaryBySymbol ?? buildWhaleDaySummaries(summaries, rows);
  rows.sort((a, b) => {
    const sa = summaryMap.get(a.symbol) ?? toWhaleDaySummary(summaries.get(a.symbol), a);
    const sb = summaryMap.get(b.symbol) ?? toWhaleDaySummary(summaries.get(b.symbol), b);
    switch (sort) {
      case "net":
        return sb.netWon - sa.netWon || sb.totalWon - sa.totalWon || b.at - a.at || b.id - a.id;
      case "count":
        return sb.totalCount - sa.totalCount || sb.totalWon - sa.totalWon || b.at - a.at || b.id - a.id;
      case "total":
        return sb.totalWon - sa.totalWon || sb.totalCount - sa.totalCount || b.at - a.at || b.id - a.id;
      default: {
        const exhaustive: never = sort;
        return exhaustive;
      }
    }
  });
  return rows;
}
