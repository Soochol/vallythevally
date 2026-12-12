import type { Market } from "../../api/generated/Market";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { ageLabel } from "../../lib/dataAge";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, type PhoneTableSort } from "../phone-ui/types";
import { startRanking } from "../ranking/rankingChoices";
import type { RankingKind } from "../../layout/windows/rankingKinds";
import {
  buildWhaleDaySummaries,
  selectWhaleRows,
  toWhaleDaySummary,
  type WhaleDaySummary,
} from "../whale/whaleModel";

export type ExploreShortcutId =
  | "screener"
  | "ranking"
  | "flow"
  | "heatmap"
  | "etf"
  | "premarket"
  | "themes"
  | "similar";

export type ExploreShortcutAction =
  | { readonly kind: "screener" }
  | { readonly kind: "ranking" }
  | { readonly kind: "flow" }
  | { readonly kind: "page"; readonly page: "heatmap" | "etf" }
  | { readonly kind: "pending" };

export interface ExploreShortcutSpec {
  readonly id: ExploreShortcutId;
  readonly label: string;
  readonly defaultSubtitle: string;
  readonly action: ExploreShortcutAction;
}

export const EXPLORE_SHORTCUTS: readonly ExploreShortcutSpec[] = Object.freeze([
  { id: "screener", label: "스크리너", defaultSubtitle: "조건식", action: { kind: "screener" } },
  { id: "ranking", label: "순위", defaultSubtitle: "거래대금", action: { kind: "ranking" } },
  { id: "flow", label: "수급", defaultSubtitle: "고래 · 프로그램", action: { kind: "flow" } },
  { id: "heatmap", label: "히트맵", defaultSubtitle: "테마 지도", action: { kind: "page", page: "heatmap" } },
  { id: "etf", label: "ETF", defaultSubtitle: "매집 레이더", action: { kind: "page", page: "etf" } },
  { id: "premarket", label: "장전", defaultSubtitle: "준비 중", action: { kind: "pending" } },
  { id: "themes", label: "테마", defaultSubtitle: "준비 중", action: { kind: "pending" } },
  { id: "similar", label: "유사 패턴", defaultSubtitle: "준비 중", action: { kind: "pending" } },
]);

export type ExploreRankingSliceId = "tradeAmount" | "gainers" | "losers" | "whale" | "program";

export type ExploreRankingSliceSpec =
  | { readonly id: Exclude<ExploreRankingSliceId, "whale">; readonly label: string; readonly source: "ranking"; readonly kind: RankingKind }
  | { readonly id: "whale"; readonly label: string; readonly source: "whale" };

export const EXPLORE_RANKING_SLICES: readonly ExploreRankingSliceSpec[] = Object.freeze([
  { id: "tradeAmount", label: "거래대금", source: "ranking", kind: "tradeAmount" },
  { id: "gainers", label: "상승", source: "ranking", kind: "gainers" },
  { id: "losers", label: "하락", source: "ranking", kind: "losers" },
  { id: "whale", label: "고래", source: "whale" },
  { id: "program", label: "프로그램", source: "ranking", kind: "program" },
]);

export const EXPLORE_PREVIEW_LIMIT = 6;
export const EXPLORE_EXPANDED_LIMIT = PHONE_MAX_QUOTE_SUBSCRIPTIONS;

export const EXPLORE_NOT_PREPARED_TEXT = "미리 만든 조건만 볼 수 있습니다";
export const EXPLORE_PENDING_TEXT = "준비 중입니다";
export const EXPLORE_UNLISTED_TEXT = "차트로 열 수 없는 종목입니다";

export function isExploreRankingSlice(value: string | null | undefined): value is ExploreRankingSliceId {
  return value !== null && value !== undefined && EXPLORE_RANKING_SLICES.some((slice) => slice.id === value);
}

export function sliceLabelOf(slice: ExploreRankingSliceId): string {
  return EXPLORE_RANKING_SLICES.find((entry) => entry.id === slice)?.label ?? "거래대금";
}

export function buildExploreRanking(
  slice: Exclude<ExploreRankingSliceId, "whale">,
  venue: Venue,
  market: RankingMarket = "all",
): Ranking {
  const spec = EXPLORE_RANKING_SLICES.find((entry) => entry.id === slice);
  const kind: RankingKind = spec && spec.source === "ranking" ? spec.kind : "tradeAmount";
  return startRanking(kind, {
    market,
    venue,
    excludes: { etfEtn: true, preferred: false },
    excludeManaged: false,
  });
}

export function marketForSlice(slice: ExploreRankingSliceId, current: RankingMarket): Market | RankingMarket {
  return slice === "program" && current === "all" ? "kospi" : current;
}

export interface ExploreWhaleRow {
  readonly rank: number;
  readonly code: SymbolCode;
  readonly name: string;
  readonly price: number | null;
  readonly netWon: number;
  readonly totalWon: number;
  readonly buyPct: number;
  readonly totalCount: number;
  readonly lastAt: number;
  readonly summary: WhaleDaySummary;
}

export function buildWhaleRankingRows(
  events: readonly WhaleEvent[],
  summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>,
  nameOf: (code: SymbolCode) => string,
): readonly ExploreWhaleRow[] {
  const daySummaries = buildWhaleDaySummaries(summaries, events);
  const ordered = selectWhaleRows(events, "net", null, summaries, {
    minWon: 0,
    side: "all",
    summaryBySymbol: daySummaries,
  });
  return ordered.map((ev, index) => {
    const summary = daySummaries.get(ev.symbol) ?? toWhaleDaySummary(summaries.get(ev.symbol), ev);
    const lastPrice = summary.lastPrice > 0 ? summary.lastPrice : ev.price > 0 ? ev.price : null;
    return {
      rank: index + 1,
      code: ev.symbol,
      name: nameOf(ev.symbol),
      price: lastPrice,
      netWon: summary.netWon,
      totalWon: summary.totalWon,
      buyPct: summary.buyPct,
      totalCount: summary.totalCount,
      lastAt: summary.lastAt,
      summary,
    };
  });
}

function figureNumberOf(row: RankingRow, key: string): number | null {
  const { figures } = row;
  switch (figures.kind) {
    case "tradeAmount":
      if (key === "tradeAmount") return figures.tradeAmount;
      if (key === "volume") return figures.volume;
      return null;
    case "tradeVolume":
      if (key === "volume") return figures.volume;
      if (key === "previousDayVolumeRate") return figures.previousDayVolumeRate;
      return null;
    case "turnover":
      if (key === "turnoverRate") return figures.turnoverRate;
      if (key === "volume") return figures.volume;
      return null;
    case "volumeSurge":
      if (key === "surgeRate") return figures.surgeRate;
      if (key === "surgeVolume") return figures.surgeVolume;
      if (key === "volume") return figures.volume;
      return null;
    case "movers":
      if (key === "priceChange") return figures.priceChange;
      if (key === "volume") return figures.volume;
      return null;
    case "expected":
      if (key === "expectedPrice") return figures.expectedPrice;
      if (key === "expectedChangeRate") return figures.expectedChangeRate;
      if (key === "expectedVolume") return figures.expectedVolume;
      return null;
    case "netAmounts":
    case "netQuantities":
      if (key === "net") return figures.net;
      if (key === "buy") return figures.buy;
      if (key === "sell") return figures.sell;
      return null;
    case "foreignStreak":
      if (key === "netD1") return figures.netD1;
      if (key === "netD2") return figures.netD2;
      if (key === "netD3") return figures.netD3;
      if (key === "netTotal") return figures.netTotal;
      if (key === "limitExhaustionRate") return figures.limitExhaustionRate;
      return null;
    case "bidAskBalance":
      if (key === "totalSellRemaining") return figures.totalSellRemaining;
      if (key === "totalBuyRemaining") return figures.totalBuyRemaining;
      if (key === "netBuyRemaining") return figures.netBuyRemaining;
      if (key === "buyRatio") return figures.buyRatio;
      return null;
    case "creditRatio":
      if (key === "creditRatio") return figures.creditRatio;
      if (key === "volume") return figures.volume;
      return null;
    case "mostViewed":
      if (key === "referencePrice") return figures.referencePrice;
      if (key === "changeFromReferenceRate") return figures.changeFromReferenceRate;
      return null;
  }
}

function compareNullableNumbers(a: number | null, b: number | null, direction: "asc" | "desc"): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "desc" ? b - a : a - b;
}

export function sortRankingRows(
  rows: readonly RankingRow[],
  sort: PhoneTableSort<string> | null,
): readonly RankingRow[] {
  if (!sort) return rows;
  const copy = [...rows];
  copy.sort((a, b) => {
    if (sort.key === "name") {
      const cmp = a.name.localeCompare(b.name, "ko");
      return (sort.direction === "asc" ? cmp : -cmp) || a.rank - b.rank;
    }
    if (sort.key === "price") {
      return compareNullableNumbers(a.price, b.price, sort.direction) || a.rank - b.rank;
    }
    if (sort.key === "changeRate") {
      return compareNullableNumbers(a.changeRate, b.changeRate, sort.direction) || a.rank - b.rank;
    }
    const fa = figureNumberOf(a, sort.key);
    const fb = figureNumberOf(b, sort.key);
    return compareNullableNumbers(fa, fb, sort.direction) || a.rank - b.rank;
  });
  return copy;
}

export function sortWhaleRankingRows(
  rows: readonly ExploreWhaleRow[],
  sort: PhoneTableSort<string> | null,
): readonly ExploreWhaleRow[] {
  if (!sort) return rows;
  const copy = [...rows];
  copy.sort((a, b) => {
    if (sort.key === "name") {
      const cmp = a.name.localeCompare(b.name, "ko");
      return (sort.direction === "asc" ? cmp : -cmp) || a.rank - b.rank;
    }
    if (sort.key === "price") {
      return compareNullableNumbers(a.price, b.price, sort.direction) || a.rank - b.rank;
    }
    if (sort.key === "netWon") {
      return compareNullableNumbers(a.netWon, b.netWon, sort.direction) || a.rank - b.rank;
    }
    if (sort.key === "totalWon") {
      return compareNullableNumbers(a.totalWon, b.totalWon, sort.direction) || a.rank - b.rank;
    }
    if (sort.key === "buyPct") {
      return compareNullableNumbers(a.buyPct, b.buyPct, sort.direction) || a.rank - b.rank;
    }
    if (sort.key === "totalCount") {
      return compareNullableNumbers(a.totalCount, b.totalCount, sort.direction) || a.rank - b.rank;
    }
    return a.rank - b.rank;
  });
  return copy;
}

export function selectPreviewQuoteCodes(
  rows: readonly { readonly code: SymbolCode; readonly listed?: boolean }[],
  visibleLimit: number,
  maxCap: number = PHONE_MAX_QUOTE_SUBSCRIPTIONS,
): readonly SymbolCode[] {
  const cap = Math.max(0, Math.min(visibleLimit, maxCap));
  if (cap === 0) return [];
  const seen = new Set<SymbolCode>();
  const out: SymbolCode[] = [];
  for (const row of rows) {
    if (row.listed === false) continue;
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    out.push(row.code);
    if (out.length >= cap) break;
  }
  return out;
}

export function formatRankingFreshness(fetchedAt: number | null, nowSeconds: number): string | null {
  if (fetchedAt === null) return null;
  const age = Math.max(0, Math.floor(nowSeconds - fetchedAt));
  if (age < 1) return "방금";
  return ageLabel(age);
}
