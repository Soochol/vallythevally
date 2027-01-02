import type { Market } from "../../api/generated/Market";
import type { NetDirection } from "../../api/generated/NetDirection";
import type { Quote } from "../../api/generated/Quote";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import type { RankingKind } from "../../layout/windows/rankingKinds";
import { ageLabel } from "../../lib/dataAge";
import { direction, formatEokAmount, formatShares } from "../../lib/format";
import { isPhoneRankTabId, type PhoneRankTabId } from "../phone-shell/routes";
import type { RankFigure } from "../phone-ui/PhoneRankRow";
import { formatStockRowTradeAmount } from "../phone-ui/PhoneStockRow";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import { startRanking } from "../ranking/rankingChoices";
import { withSign } from "../market-window/format";
import { signedEok } from "../ranking/rankingFormat";
import {
  buildWhaleDaySummaries,
  type WhaleDaySummary,
} from "../whale/whaleModel";

export type RankSliceId = PhoneRankTabId;

export type RankSliceSpec =
  | {
      readonly id: Exclude<RankSliceId, "whale">;
      readonly label: string;
      readonly source: "ranking";
      readonly kind: RankingKind;
    }
  | { readonly id: "whale"; readonly label: string; readonly source: "whale" };

export const RANK_SLICES: readonly RankSliceSpec[] = Object.freeze([
  { id: "tradeAmount", label: "거래대금", source: "ranking", kind: "tradeAmount" },
  { id: "gainers", label: "상승", source: "ranking", kind: "gainers" },
  { id: "losers", label: "하락", source: "ranking", kind: "losers" },
  { id: "whale", label: "고래", source: "whale" },
  { id: "program", label: "프로그램", source: "ranking", kind: "program" },
]);

export const RANK_LIST_LIMIT = PHONE_MAX_QUOTE_SUBSCRIPTIONS;
export const RANK_NOT_PREPARED_TEXT = "미리 만든 조건만 볼 수 있습니다";
export const RANK_UNLISTED_TEXT = "차트로 열 수 없는 종목입니다";

export function isRankSlice(value: string | null | undefined): value is RankSliceId {
  return isPhoneRankTabId(value);
}

export function buildRankQuery(
  slice: Exclude<RankSliceId, "whale">,
  venue: Venue,
  market: RankingMarket = "all",
  programDirection: NetDirection = "netBuy",
): Ranking {
  const spec = RANK_SLICES.find((entry) => entry.id === slice);
  const kind: RankingKind = spec && spec.source === "ranking" ? spec.kind : "tradeAmount";
  const base = startRanking(kind, {
    market,
    venue,
    excludes: { etfEtn: true, preferred: false },
    excludeManaged: false,
  });
  if (base.kind === "program") {
    return { ...base, direction: programDirection };
  }
  return base;
}

export function marketForRankSlice(
  slice: RankSliceId,
  current: RankingMarket,
): Market | RankingMarket {
  return slice === "program" && current === "all" ? "kospi" : current;
}

export interface RankWhaleRow {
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
): readonly RankWhaleRow[] {
  const daySummaries = buildWhaleDaySummaries(summaries, events);
  const ordered = [...daySummaries]
    .filter(([, summary]) => summary.totalCount > 0)
    .sort(([, a], [, b]) => b.netWon - a.netWon || b.totalWon - a.totalWon || b.lastAt - a.lastAt);
  return ordered.map(([code, summary], index) => ({
    rank: index + 1,
    code,
    name: nameOf(code),
    price: summary.lastPrice > 0 ? summary.lastPrice : null,
    netWon: summary.netWon,
    totalWon: summary.totalWon,
    buyPct: summary.buyPct,
    totalCount: summary.totalCount,
    lastAt: summary.lastAt,
    summary,
  }));
}

export function selectRankQuoteCodes(
  rows: readonly { readonly code: SymbolCode; readonly listed?: boolean }[],
  limit: number = RANK_LIST_LIMIT,
  maxCap: number = PHONE_MAX_QUOTE_SUBSCRIPTIONS,
): readonly SymbolCode[] {
  const cap = Math.max(0, Math.min(limit, maxCap));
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

export function formatRankingFreshness(
  fetchedAt: number | null,
  nowSeconds: number,
): string | null {
  if (fetchedAt === null) return null;
  const age = Math.max(0, Math.floor(nowSeconds - fetchedAt));
  if (age < 1) return "방금";
  return ageLabel(age);
}

export function rankFigureOf(
  slice: Exclude<RankSliceId, "whale">,
  row: RankingRow,
  liveQuote?: Quote | null,
): RankFigure | null {
  if (slice !== "program") {
    const liveAmount = formatStockRowTradeAmount(liveQuote?.tradedMillionWon);
    if (liveAmount !== null) return { text: liveAmount, direction: null };
    if (row.figures.kind === "tradeAmount" && row.figures.tradeAmount > 0) {
      return { text: formatEokAmount(row.figures.tradeAmount), direction: null };
    }
    return null;
  }
  if (row.figures.kind === "netAmounts") {
    return { text: signedEok(row.figures.net), direction: direction(row.figures.net) };
  }
  if (row.figures.kind === "netQuantities") {
    return { text: withSign(row.figures.net, formatShares(Math.abs(row.figures.net))), direction: direction(row.figures.net) };
  }
  return null;
}

export function rankAmountOf(
  slice: Exclude<RankSliceId, "whale">,
  row: RankingRow,
  liveQuote?: Quote | null,
): number | null {
  if (slice === "program") {
    return row.figures.kind === "netAmounts" || row.figures.kind === "netQuantities" ? row.figures.net : null;
  }
  const liveMillionWon = liveQuote?.tradedMillionWon;
  if (liveMillionWon !== undefined && liveMillionWon > 0) return liveMillionWon * 1_000_000;
  return row.figures.kind === "tradeAmount" ? row.figures.tradeAmount : null;
}

export function whaleFigureOf(row: RankWhaleRow): RankFigure {
  return { text: signedEok(row.netWon), direction: direction(row.netWon) };
}
