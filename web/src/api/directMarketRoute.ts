import { isMinutePeriod } from "../lib/symbol";
import { type EngineMarketQuery, readMarketQuery } from "./marketQuery";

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
  | "shared_news"
  | "other";

export type MarketRouteDecision =
  | { readonly route: "direct"; readonly query: EngineMarketQuery }
  | { readonly route: "front_door"; readonly reason: FrontDoorReason };

const SIGNED_INT = /^-?\d+$/;
const UNSIGNED_INT = /^\d+$/;
const MICRO_SYMBOL_SUBPATHS: ReadonlySet<string> = new Set([
  "tick-cvd",
  "program-series",
  "tape-velocity",
  "foreign-broker-series",
  "volume-profile",
  "micro-events",
  "fresh-walls",
  "quote-totals",
  "investor-sides",
  "quote-depth",
]);

const frontDoor = (reason: FrontDoorReason): MarketRouteDecision => ({ route: "front_door", reason });

function direct(raw: { readonly type: EngineMarketQuery["type"] } & Readonly<Record<string, unknown>>): MarketRouteDecision {
  const query = readMarketQuery(raw);
  return query === null ? frontDoor("other") : { route: "direct", query };
}

const integerOf = (raw: string, pattern: RegExp): number => (pattern.test(raw) ? Number(raw) : Number.NaN);

function countParam<T>(params: URLSearchParams, name: string, fallback: T): number | T {
  const raw = params.get(name);
  return raw === null ? fallback : integerOf(raw, UNSIGNED_INT);
}

const venueParam = (params: URLSearchParams): string => params.get("venue") ?? "combined";
const themeDaysParam = (params: URLSearchParams): number => countParam(params, params.has("periodDays") ? "periodDays" : "days", 1);
const rangeParams = (params: URLSearchParams) => ({ from: params.get("from"), to: params.get("to") });

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function regularParam(params: URLSearchParams): boolean | string {
  const raw = params.get("regular");
  if (raw === null || raw === "0" || raw === "false") return false;
  return raw === "1" || raw === "true" ? true : raw;
}

function classifyBars(params: URLSearchParams, nowSec: number): MarketRouteDecision {
  const rawBefore = params.get("before");
  const before = rawBefore === null ? null : integerOf(rawBefore, SIGNED_INT);
  const decision = direct({
    type: "bars",
    symbol: params.get("symbol"),
    venue: params.get("venue"),
    period: params.get("period"),
    before,
    limit: countParam(params, "limit", 500),
    regularHours: regularParam(params),
  });
  if (decision.route === "direct" && before !== null && nowSec - before > ONE_YEAR_SECS && isMinutePeriod(params.get("period")!)) {
    return frontDoor("minute_beyond_one_year");
  }
  return decision;
}

function classifySymbolSubpath(code: string, rest: readonly string[], params: URLSearchParams): MarketRouteDecision {
  const head = rest[0];
  if (head === undefined) return frontDoor("shared_symbol_directory");
  if (head === "trades" && rest.length === 2 && rest[1] === "older") return frontDoor("older_trades");
  if (head === "book-replay") return frontDoor("book_replay");
  if (head === "brokers") return frontDoor("broker_history");
  if (head === "expected-history" || head === "premarket") return frontDoor("event_history");
  if (head === "financials" || head === "company-figures") return frontDoor("financials");
  if (head === "move-reason" || head === "move-reasons" || head === "story") return frontDoor("shared_news");
  if (head === "etf") return frontDoor("etf");
  if (rest.length === 1 && MICRO_SYMBOL_SUBPATHS.has(head)) return frontDoor("micro_indicator");
  if (rest.length !== 1) return frontDoor("other");
  switch (head) {
    case "trades":
      return direct({ type: "trades", symbol: code, venue: venueParam(params), limit: countParam(params, "limit", 200), pages: countParam(params, "pages", 30), minAmount: countParam(params, "min_amount", 0) });
    case "order-book":
      return direct({ type: "order_book", symbol: code, venue: venueParam(params) });
    case "day-summary":
      return direct({ type: "day_summary", symbol: code, venue: venueParam(params) });
    case "krx-close":
      return direct({ type: "krx_close", symbol: code });
    case "fundamentals":
      return direct({ type: "fundamentals", symbol: code });
    case "program-trades":
      return direct({ type: "program_trades", symbol: code, pages: countParam(params, "pages", null), cursor: params.get("cursor") ?? undefined });
    case "foreign-holdings":
      return direct({ type: "foreign_holdings", symbol: code, ...rangeParams(params) });
    case "investor-net-shares":
      return direct({ type: "investor_net_shares", symbol: code, ...rangeParams(params) });
    case "investor-days":
      return direct({ type: "investor_days", symbol: code, ...rangeParams(params), unit: params.get("unit") });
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
  if (pathname === "/api/market-briefs") return frontDoor("shared_news");
  if (pathname === "/api/move-reasons") return frontDoor("shared_news");
  if (startsWithSegment(pathname, "/api/news")) return frontDoor("shared_news");
  if (pathname === "/api/symbols") return frontDoor("shared_symbol_directory");
  if (pathname.startsWith("/api/symbols/")) {
    const segments = pathname.slice("/api/symbols/".length).split("/");
    const rawCode = segments[0];
    if (!rawCode) return frontDoor("other");
    const code = safeDecode(rawCode);
    if (code === null) return frontDoor("other");
    return classifySymbolSubpath(code, segments.slice(1), searchParams);
  }
  if (pathname === "/api/kiwoom-themes") return direct({ type: "kiwoom_themes", periodDays: themeDaysParam(searchParams), venue: venueParam(searchParams) });
  if (pathname.startsWith("/api/kiwoom-themes/")) {
    const code = safeDecode(pathname.slice("/api/kiwoom-themes/".length));
    return direct({ type: "kiwoom_theme_members", code, periodDays: themeDaysParam(searchParams), venue: venueParam(searchParams) });
  }
  if (startsWithSegment(pathname, "/api/book-replay")) return frontDoor("book_replay");
  if (startsWithSegment(pathname, "/api/watch/micro") || pathname === "/api/watch/day" || startsWithSegment(pathname, "/api/whales")) return frontDoor("micro_indicator");
  if (startsWithSegment(pathname, "/api/premarket")) return frontDoor("event_history");
  if (startsWithSegment(pathname, "/api/financials")) return frontDoor("financials");
  if (startsWithSegment(pathname, "/api/etf") || startsWithSegment(pathname, "/api/etfs")) return frontDoor("etf");
  if (startsWithSegment(pathname, "/api/market-overview")) return frontDoor("shared_market_overview");
  if (pathname === "/api/quotes") return frontDoor("shared_quotes");
  if (startsWithSegment(pathname, "/api/heatmap") || startsWithSegment(pathname, "/v1/heatmap")) return frontDoor("shared_heatmap");
  return frontDoor("other");
}
