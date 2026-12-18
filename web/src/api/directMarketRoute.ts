import type { InvestorUnit } from "./generated/InvestorUnit";
import type { Period } from "./generated/Period";
import type { Venue } from "./generated/Venue";

export type EngineMarketQuery =
  | { readonly type: "bars"; readonly symbol: string; readonly venue: Venue | null; readonly period: Period; readonly before: number | null; readonly limit: number; readonly regularHours?: boolean }
  | { readonly type: "trades"; readonly symbol: string; readonly venue: Venue; readonly limit: number; readonly pages: number; readonly minAmount: number }
  | { readonly type: "order_book"; readonly symbol: string; readonly venue: Venue }
  | { readonly type: "day_summary"; readonly symbol: string; readonly venue: Venue }
  | { readonly type: "krx_close"; readonly symbol: string }
  | { readonly type: "fundamentals"; readonly symbol: string }
  | { readonly type: "program_trades"; readonly symbol: string; readonly pages: number | null; readonly cursor?: string }
  | { readonly type: "foreign_holdings"; readonly symbol: string; readonly from: string; readonly to: string }
  | { readonly type: "investor_net_shares"; readonly symbol: string; readonly from: string; readonly to: string }
  | { readonly type: "investor_days"; readonly symbol: string; readonly from: string; readonly to: string; readonly unit: InvestorUnit }
  | { readonly type: "kiwoom_themes"; readonly periodDays: number; readonly venue: Venue }
  | { readonly type: "kiwoom_theme_members"; readonly code: string; readonly periodDays: number; readonly venue: Venue }
  | { readonly type: "news_list"; readonly date: string; readonly symbol: string | null; readonly cursor: string | null }
  | { readonly type: "news_article"; readonly date: string; readonly seq: string; readonly pressCode: string; readonly categoryCode: string };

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

export const ONE_YEAR_SECS = 365 * 86_400;

export type FrontDoorReason =
  | "minute_beyond_one_year"
  | "jump_bars"
  | "older_trades"
  | "book_replay"
  | "broker_history"
  | "micro_indicator"
  | "event_history"
  | "screener_backtest"
  | "financials"
  | "etf"
  | "shared_rankings"
  | "shared_market_overview"
  | "shared_quotes"
  | "shared_symbol_directory"
  | "shared_heatmap"
  | "other";

export type MarketRouteDecision =
  | { readonly route: "direct"; readonly query: EngineMarketQuery }
  | { readonly route: "front_door"; readonly reason: FrontDoorReason };

const STOCK_SYMBOL = /^[0-9A-Z]{6}$/;
const INDEX_SYMBOL = /^IDX:[0-9]{3}$/;
const THEME_CODE = /^[A-Za-z0-9]{1,6}$/;
const KST_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SIGNED_INT = /^-?\d+$/;
const UNSIGNED_INT = /^\d+$/;
const MAX_PROGRAM_CURSOR_LENGTH = 340;
const VENUES: ReadonlySet<string> = new Set<Venue>(["combined", "krx", "nxt"]);
const INTRADAY_PERIODS: ReadonlySet<string> = new Set<Period>(["1m", "3m", "5m", "10m", "15m", "30m", "60m"]);
const PERIODS: ReadonlySet<string> = new Set<Period>(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D", "W", "M", "Q", "Y"]);
const INVESTOR_UNITS: ReadonlySet<string> = new Set<InvestorUnit>(["amount", "shares"]);
const MICRO_SYMBOL_SUBPATHS: ReadonlySet<string> = new Set([
  "tick-cvd",
  "program-series",
  "tape-velocity",
  "foreign-broker-series",
  "volume-profile",
  "micro-events",
  "fresh-walls",
  "quote-totals",
  "quote-depth",
]);

const frontDoor = (reason: FrontDoorReason): MarketRouteDecision => ({ route: "front_door", reason });
const direct = (query: EngineMarketQuery): MarketRouteDecision => ({ route: "direct", query });

const isVenue = (value: string | null): value is Venue => value !== null && VENUES.has(value);
const isPeriod = (value: string | null): value is Period => value !== null && PERIODS.has(value);
const isInvestorUnit = (value: string | null): value is InvestorUnit => value !== null && INVESTOR_UNITS.has(value);
const isStockSymbol = (value: string): boolean => STOCK_SYMBOL.test(value);
const isIndexSymbol = (value: string): boolean => INDEX_SYMBOL.test(value);

function parseSignedInt(raw: string | null): number | null {
  if (raw === null || !SIGNED_INT.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function parseUnsignedInt(raw: string | null): number | null {
  if (raw === null || !UNSIGNED_INT.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function isValidKstDate(value: string | null): value is string {
  if (value === null) return false;
  const match = KST_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseDateRange(params: URLSearchParams): { readonly from: string; readonly to: string } | null {
  const from = params.get("from");
  const to = params.get("to");
  if (!isValidKstDate(from) || !isValidKstDate(to) || from > to) return null;
  return { from, to };
}

function parseOptionalVenue(params: URLSearchParams): Venue | null {
  const raw = params.get("venue");
  if (raw === null) return "combined";
  return isVenue(raw) ? raw : null;
}

function parseThemePeriodDays(params: URLSearchParams): number | null {
  const raw = params.get("periodDays") ?? params.get("days");
  if (raw === null) return 1;
  const parsed = parseUnsignedInt(raw);
  return parsed !== null && parsed >= 1 && parsed <= 99 ? parsed : null;
}

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function effectiveRegularHours(venue: Venue | null, regularHoursOnly: boolean): boolean {
  return regularHoursOnly && (venue === "combined" || venue === "krx");
}

function parseRegularParam(raw: string | null): boolean | null {
  if (raw === null || raw === "0" || raw === "false") return false;
  if (raw === "1" || raw === "true") return true;
  return null;
}

function classifyBars(params: URLSearchParams, nowSec: number): MarketRouteDecision {
  const symbol = params.get("symbol");
  const period = params.get("period");
  if (symbol === null || !isPeriod(period)) return frontDoor("other");
  let venue: Venue | null;
  if (isStockSymbol(symbol)) {
    const rawVenue = params.get("venue");
    if (!isVenue(rawVenue)) return frontDoor("other");
    venue = rawVenue;
  } else if (isIndexSymbol(symbol)) {
    if (params.has("venue")) return frontDoor("other");
    venue = null;
  } else {
    return frontDoor("other");
  }
  const rawBefore = params.get("before");
  const before = rawBefore === null ? null : parseSignedInt(rawBefore);
  if (rawBefore !== null && before === null) return frontDoor("other");
  if (INTRADAY_PERIODS.has(period) && before !== null && nowSec - before > ONE_YEAR_SECS) {
    return frontDoor("minute_beyond_one_year");
  }
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? 500 : parseUnsignedInt(rawLimit);
  if (limit === null || limit < 1 || limit > 1000) return frontDoor("other");
  const regular = parseRegularParam(params.get("regular"));
  if (regular === null) return frontDoor("other");
  return direct(
    effectiveRegularHours(venue, regular)
      ? { type: "bars", symbol, venue, period, before, limit, regularHours: true }
      : { type: "bars", symbol, venue, period, before, limit },
  );
}

function classifySymbolSubpath(code: string, rest: readonly string[], params: URLSearchParams): MarketRouteDecision {
  const head = rest[0];
  if (head === undefined) return frontDoor("shared_symbol_directory");
  if (head === "trades" && rest.length === 2 && rest[1] === "older") return frontDoor("older_trades");
  if (head === "book-replay") return frontDoor("book_replay");
  if (head === "brokers") return frontDoor("broker_history");
  if (head === "expected-history" || head === "premarket") return frontDoor("event_history");
  if (head === "financials") return frontDoor("financials");
  if (head === "etf") return frontDoor("etf");
  if (rest.length === 1 && MICRO_SYMBOL_SUBPATHS.has(head)) return frontDoor("micro_indicator");
  if (rest.length !== 1 || !isStockSymbol(code)) return frontDoor("other");
  switch (head) {
    case "trades": {
      const venue = parseOptionalVenue(params);
      if (venue === null) return frontDoor("other");
      const rawLimit = params.get("limit");
      const limit = rawLimit === null ? 200 : parseUnsignedInt(rawLimit);
      if (limit === null || limit < 1 || limit > 500) return frontDoor("other");
      const rawPages = params.get("pages");
      const pages = rawPages === null ? 30 : parseUnsignedInt(rawPages);
      if (pages === null || pages < 1 || pages > 30) return frontDoor("other");
      const rawMinAmount = params.get("min_amount");
      const minAmount = rawMinAmount === null ? 0 : parseUnsignedInt(rawMinAmount);
      if (minAmount === null) return frontDoor("other");
      return direct({
        type: "trades",
        symbol: code,
        venue,
        limit,
        pages,
        minAmount,
      });
    }
    case "order-book": {
      const venue = parseOptionalVenue(params);
      return venue === null ? frontDoor("other") : direct({ type: "order_book", symbol: code, venue });
    }
    case "day-summary": {
      const venue = parseOptionalVenue(params);
      return venue === null ? frontDoor("other") : direct({ type: "day_summary", symbol: code, venue });
    }
    case "krx-close":
      return direct({ type: "krx_close", symbol: code });
    case "fundamentals":
      return direct({ type: "fundamentals", symbol: code });
    case "program-trades": {
      const rawPages = params.get("pages");
      const pages = rawPages === null ? null : parseUnsignedInt(rawPages);
      if (rawPages !== null && (pages === null || pages < 1 || pages > 30)) return frontDoor("other");
      const cursor = params.get("cursor");
      if (cursor === null) return direct({ type: "program_trades", symbol: code, pages });
      if (cursor.length === 0 || cursor.length > MAX_PROGRAM_CURSOR_LENGTH) return frontDoor("other");
      return direct({ type: "program_trades", symbol: code, pages, cursor });
    }
    case "foreign-holdings": {
      const range = parseDateRange(params);
      return range === null ? frontDoor("other") : direct({ type: "foreign_holdings", symbol: code, from: range.from, to: range.to });
    }
    case "investor-net-shares": {
      const range = parseDateRange(params);
      return range === null ? frontDoor("other") : direct({ type: "investor_net_shares", symbol: code, from: range.from, to: range.to });
    }
    case "investor-days": {
      const range = parseDateRange(params);
      const unit = params.get("unit");
      if (range === null || !isInvestorUnit(unit)) return frontDoor("other");
      return direct({ type: "investor_days", symbol: code, from: range.from, to: range.to, unit });
    }
    default:
      return frontDoor("other");
  }
}

function startsWithSegment(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function classifyMarketRequest(method: string, path: string, nowSec: number): MarketRouteDecision {
  if (!path.startsWith("/")) return frontDoor("other");
  let url: URL;
  try {
    url = new URL(path, "http://local.invalid");
  } catch {
    return frontDoor("other");
  }
  const verb = method.toUpperCase();
  const { pathname, searchParams } = url;
  if (startsWithSegment(pathname, "/api/rankings")) return frontDoor("shared_rankings");
  if (startsWithSegment(pathname, "/api/backtest/vi")) return frontDoor("event_history");
  if (startsWithSegment(pathname, "/api/screener") || startsWithSegment(pathname, "/api/screens") || startsWithSegment(pathname, "/api/backtest")) {
    return frontDoor("screener_backtest");
  }
  if (verb !== "GET") return frontDoor("other");
  if (pathname === "/api/bars") return classifyBars(searchParams, nowSec);
  if (pathname === "/api/bars/jump") return frontDoor("jump_bars");
  if (pathname === "/api/symbols") return frontDoor("shared_symbol_directory");
  if (pathname.startsWith("/api/symbols/")) {
    const segments = pathname.slice("/api/symbols/".length).split("/");
    const rawCode = segments[0];
    if (!rawCode) return frontDoor("other");
    const code = safeDecode(rawCode);
    if (code === null) return frontDoor("other");
    return classifySymbolSubpath(code, segments.slice(1), searchParams);
  }
  if (pathname === "/api/kiwoom-themes") {
    const periodDays = parseThemePeriodDays(searchParams);
    const venue = parseOptionalVenue(searchParams);
    if (periodDays === null || venue === null) return frontDoor("other");
    return direct({ type: "kiwoom_themes", periodDays, venue });
  }
  if (pathname.startsWith("/api/kiwoom-themes/")) {
    const rawCode = pathname.slice("/api/kiwoom-themes/".length);
    if (rawCode.includes("/")) return frontDoor("other");
    const code = safeDecode(rawCode);
    const periodDays = parseThemePeriodDays(searchParams);
    const venue = parseOptionalVenue(searchParams);
    if (code === null || !THEME_CODE.test(code) || periodDays === null || venue === null) return frontDoor("other");
    return direct({ type: "kiwoom_theme_members", code, periodDays, venue });
  }
  if (startsWithSegment(pathname, "/api/book-replay")) return frontDoor("book_replay");
  if (startsWithSegment(pathname, "/api/watch/micro")) return frontDoor("micro_indicator");
  if (startsWithSegment(pathname, "/api/premarket")) return frontDoor("event_history");
  if (startsWithSegment(pathname, "/api/financials")) return frontDoor("financials");
  if (startsWithSegment(pathname, "/api/etf") || startsWithSegment(pathname, "/api/etfs")) return frontDoor("etf");
  if (startsWithSegment(pathname, "/api/market-overview")) return frontDoor("shared_market_overview");
  if (pathname === "/api/quotes") return frontDoor("shared_quotes");
  if (startsWithSegment(pathname, "/api/heatmap") || startsWithSegment(pathname, "/v1/heatmap")) return frontDoor("shared_heatmap");
  return frontDoor("other");
}
