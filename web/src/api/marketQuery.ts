import { isStockCode, PERIODS } from "../lib/symbol";
import { isBoolean, isIntIn, isNullOr, isOneOf, matches, queryReader } from "../lib/wireQuery";
import type { InvestorUnit } from "./generated/InvestorUnit";
import type { MarketQuery } from "./generated/MarketQuery";
import type { Venue } from "./generated/Venue";

export type EngineMarketQuery = MarketQuery;

export type EngineMarketQueryError =
  | "not_connected"
  | "rate_limited"
  | "broker_unavailable"
  | "beyond_direct_range"
  | "invalid_request"
  | "unknown_symbol"
  | "cancelled";

export type EngineMarketQueryOutcome =
  | { readonly status: "ok"; readonly json: string }
  | { readonly status: "err"; readonly reason: EngineMarketQueryError };

const MAX_PROGRAM_CURSOR_LENGTH = 340;
const KST_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isIndexCode = matches(/^IDX:[0-9]{3}$/);
const isBarsSymbol = (value: unknown): value is string => isStockCode(value) || isIndexCode(value);
const isVenue = isOneOf<Venue>(["combined", "krx", "nxt"]);
const isPageCount = isIntIn(1, 30);
const isThemeDays = isIntIn(1, 99);

function isKstDate(value: unknown): value is string {
  const match = typeof value === "string" ? KST_DATE.exec(value) : null;
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function effectiveRegularHours(venue: Venue | null, regularHoursOnly: boolean): boolean {
  return regularHoursOnly && (venue === "combined" || venue === "krx");
}

type BarsQuery = Extract<MarketQuery, { type: "bars" }>;

function settleBars({ regularHours, ...bars }: BarsQuery): BarsQuery | null {
  if (isStockCode(bars.symbol) === (bars.venue === null)) return null;
  return effectiveRegularHours(bars.venue, regularHours === true) ? { ...bars, regularHours: true } : bars;
}

const settleRange = <Q extends { readonly from: string; readonly to: string }>(query: Q): Q | null => (query.from <= query.to ? query : null);
const dateRange = { symbol: isStockCode, from: isKstDate, to: isKstDate };

export const readMarketQuery = queryReader<MarketQuery>({
  bars: {
    fields: {
      symbol: isBarsSymbol,
      venue: isNullOr(isVenue),
      period: isOneOf(PERIODS),
      before: isNullOr(isIntIn(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)),
      limit: isIntIn(1, 1000),
      regularHours: { optional: isBoolean },
    },
    settle: settleBars,
  },
  trades: { fields: { symbol: isStockCode, venue: isVenue, limit: isIntIn(1, 500), pages: isPageCount, minAmount: isIntIn(0, Number.MAX_SAFE_INTEGER) } },
  order_book: { fields: { symbol: isStockCode, venue: isVenue } },
  day_summary: { fields: { symbol: isStockCode, venue: isVenue } },
  krx_close: { fields: { symbol: isStockCode } },
  fundamentals: { fields: { symbol: isStockCode } },
  program_trades: { fields: { symbol: isStockCode, pages: isNullOr(isPageCount), cursor: { optional: matches(new RegExp(`^[^]{1,${MAX_PROGRAM_CURSOR_LENGTH}}$`)) } } },
  foreign_holdings: { fields: dateRange, settle: settleRange },
  investor_net_shares: { fields: dateRange, settle: settleRange },
  investor_days: { fields: { ...dateRange, unit: isOneOf<InvestorUnit>(["amount", "shares"]) }, settle: settleRange },
  kiwoom_themes: { fields: { periodDays: isThemeDays, venue: isVenue } },
  kiwoom_theme_members: { fields: { code: matches(/^[A-Za-z0-9]{1,6}$/), periodDays: isThemeDays, venue: isVenue } },
});
