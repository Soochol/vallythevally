import { describe, expect, test } from "vitest";
import { classifyMarketRequest, ONE_YEAR_SECS, type FrontDoorReason } from "./directMarketRoute";

const NOW_SEC = 1_794_214_800;

describe("directMarketRoute", () => {
  test("classifies all 12 direct market REST endpoints into EngineMarketQuery", () => {
    expect(classifyMarketRequest("GET", "/api/bars?symbol=005930&venue=combined&period=1m&limit=500", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500 },
    });
    expect(classifyMarketRequest("GET", `/api/bars?symbol=005930&venue=krx&period=5m&before=${NOW_SEC - ONE_YEAR_SECS}&limit=200`, NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "bars", symbol: "005930", venue: "krx", period: "5m", before: NOW_SEC - ONE_YEAR_SECS, limit: 200 },
    });
    for (const period of ["120m", "240m"] as const) {
      expect(classifyMarketRequest("GET", `/api/bars?symbol=005930&venue=combined&period=${period}&limit=500`, NOW_SEC)).toEqual({
        route: "direct",
        query: { type: "bars", symbol: "005930", venue: "combined", period, before: null, limit: 500 },
      });
    }
    expect(classifyMarketRequest("GET", `/api/bars?symbol=IDX:001&period=D&before=${NOW_SEC - ONE_YEAR_SECS * 10}`, NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "bars", symbol: "IDX:001", venue: null, period: "D", before: NOW_SEC - ONE_YEAR_SECS * 10, limit: 500 },
    });
    for (const period of ["D", "W", "M", "Q", "Y"] as const) {
      expect(classifyMarketRequest("GET", `/api/bars?symbol=005930&venue=nxt&period=${period}&before=${NOW_SEC - ONE_YEAR_SECS * 5}`, NOW_SEC)).toEqual({
        route: "direct",
        query: { type: "bars", symbol: "005930", venue: "nxt", period, before: NOW_SEC - ONE_YEAR_SECS * 5, limit: 500 },
      });
    }
    expect(classifyMarketRequest("GET", "/api/symbols/005930/trades", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "trades", symbol: "005930", venue: "combined", limit: 200, pages: 30, minAmount: 0 },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/trades?venue=krx&limit=500&pages=30&min_amount=1000000", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "trades", symbol: "005930", venue: "krx", limit: 500, pages: 30, minAmount: 1_000_000 },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/order-book?venue=nxt", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "order_book", symbol: "005930", venue: "nxt" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/order-book", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "order_book", symbol: "005930", venue: "combined" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/day-summary?venue=krx", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "day_summary", symbol: "005930", venue: "krx" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/krx-close", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "krx_close", symbol: "005930" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/fundamentals", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "fundamentals", symbol: "005930" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/program-trades", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "program_trades", symbol: "005930", pages: null },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/program-trades?pages=5", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "program_trades", symbol: "005930", pages: 5 },
    });
    expect(classifyMarketRequest("GET", `/api/symbols/005930/program-trades?cursor=${encodeURIComponent("20261109:a-B_1:NEXT:2")}`, NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "program_trades", symbol: "005930", pages: null, cursor: "20261109:a-B_1:NEXT:2" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/foreign-holdings?from=2026-11-01&to=2026-11-09", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "foreign_holdings", symbol: "005930", from: "2026-11-01", to: "2026-11-09" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/investor-net-shares?from=2026-11-01&to=2026-11-09", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "investor_net_shares", symbol: "005930", from: "2026-11-01", to: "2026-11-09" },
    });
    expect(classifyMarketRequest("GET", "/api/symbols/005930/investor-days?from=2026-11-01&to=2026-11-09&unit=amount", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "investor_days", symbol: "005930", from: "2026-11-01", to: "2026-11-09", unit: "amount" },
    });
    expect(classifyMarketRequest("GET", "/api/kiwoom-themes?periodDays=5&venue=krx", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "kiwoom_themes", periodDays: 5, venue: "krx" },
    });
    expect(classifyMarketRequest("GET", "/api/kiwoom-themes?days=10", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "kiwoom_themes", periodDays: 10, venue: "combined" },
    });
    expect(classifyMarketRequest("GET", "/api/kiwoom-themes/101?periodDays=5", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "kiwoom_theme_members", code: "101", periodDays: 5, venue: "combined" },
    });
    expect(classifyMarketRequest("GET", "/api/kiwoom-themes/A12?days=3&venue=nxt", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "kiwoom_theme_members", code: "A12", periodDays: 3, venue: "nxt" },
    });
  });

  test("routes every front-door-only category with explicit reason", () => {
    const cases: readonly (readonly [string, string, FrontDoorReason])[] = [
      ["GET", `/api/bars?symbol=005930&venue=combined&period=1m&before=${NOW_SEC - ONE_YEAR_SECS - 1}`, "minute_beyond_one_year"],
      ["GET", `/api/bars?symbol=IDX:001&period=60m&before=${NOW_SEC - ONE_YEAR_SECS - 1}`, "minute_beyond_one_year"],
      ["GET", `/api/bars?symbol=005930&venue=combined&period=120m&before=${NOW_SEC - ONE_YEAR_SECS - 1}`, "minute_beyond_one_year"],
      ["GET", `/api/bars?symbol=005930&venue=combined&period=240m&before=${NOW_SEC - ONE_YEAR_SECS - 1}`, "minute_beyond_one_year"],
      ["GET", "/api/bars/jump?symbol=005930&venue=combined&period=1m&date=2026-11-01", "jump_bars"],
      ["GET", "/api/symbols/005930/trades/older?venue=combined&until_sec=34200", "older_trades"],
      ["GET", "/api/book-replay/access", "book_replay"],
      ["GET", "/api/symbols/005930/book-replay?date=2026-11-06", "book_replay"],
      ["GET", "/api/symbols/005930/book-replay/days", "book_replay"],
      ["GET", "/api/symbols/005930/brokers?date=20261109", "broker_history"],
      ["GET", "/api/symbols/005930/brokers/days", "broker_history"],
      ["GET", "/api/symbols/005930/tick-cvd?period=1m", "micro_indicator"],
      ["GET", "/api/symbols/005930/program-series?period=1m", "micro_indicator"],
      ["GET", "/api/watch/micro?symbols=005930", "micro_indicator"],
      ["GET", "/api/watch/day?symbols=005930&venue=combined", "micro_indicator"],
      ["GET", "/api/whales/flow?minWon=50000000", "micro_indicator"],
      ["GET", "/api/symbols/005930/investor-sides", "micro_indicator"],
      ["GET", "/api/symbols/005930/tape-velocity?period=1m", "micro_indicator"],
      ["GET", "/api/symbols/005930/foreign-broker-series?period=1m", "micro_indicator"],
      ["GET", "/api/symbols/005930/volume-profile", "micro_indicator"],
      ["GET", "/api/symbols/005930/micro-events", "micro_indicator"],
      ["GET", "/api/symbols/005930/fresh-walls", "micro_indicator"],
      ["GET", "/api/symbols/005930/quote-totals", "micro_indicator"],
      ["GET", "/api/symbols/005930/quote-depth", "micro_indicator"],
      ["GET", "/api/symbols/005930/expected-history", "event_history"],
      ["GET", "/api/premarket/snapshot", "event_history"],
      ["GET", "/api/symbols/005930/premarket/days", "event_history"],
      ["GET", "/api/backtest/vi?code=005930&from=2026-01-01&to=2026-11-09", "event_history"],
      ["GET", "/api/screener/status", "screener_backtest"],
      ["POST", "/api/screener/run", "screener_backtest"],
      ["GET", "/api/screens", "screener_backtest"],
      ["POST", "/api/backtest/run", "screener_backtest"],
      ["GET", "/api/symbols/005930/financials?period=annual", "financials"],
      ["GET", "/api/symbols/005930/company-figures", "financials"],
      ["GET", "/api/etf/funds", "etf"],
      ["GET", "/api/etf/stocks/005930", "etf"],
      ["POST", "/api/rankings", "shared_rankings"],
      ["GET", "/api/market-overview/themes", "shared_market_overview"],
      ["GET", "/api/market-overview/indices", "shared_market_overview"],
      ["GET", "/api/quotes?symbols=005930&venue=combined", "shared_quotes"],
      ["GET", "/api/symbols?q=005930", "shared_symbol_directory"],
      ["GET", "/api/symbols/005930", "shared_symbol_directory"],
      ["GET", "/api/heatmap/board?venue=combined", "shared_heatmap"],
      ["GET", "/api/heatmap/themes", "shared_heatmap"],
      ["GET", "/v1/heatmap/catalog", "shared_heatmap"],
      ["GET", "/api/news?date=2026-11-09", "shared_news"],
      ["GET", "/api/market-briefs?date=2026-11-09", "shared_news"],
      ["GET", "/api/move-reasons?direction=up&limit=5", "shared_news"],
      ["GET", "/api/symbols/005930/move-reason", "shared_news"],
      ["GET", "/api/symbols/005930/move-reasons/history?limit=30", "shared_news"],
      ["GET", "/api/symbols/005930/story", "shared_news"],
      ["GET", "/api/news?date=2026-11-09&symbol=005930&cursor=0%3Anext", "shared_news"],
      ["GET", "/api/news/article?date=2026-11-09&seq=0001&pressCode=01&categoryCode=10", "shared_news"],
    ];
    for (const [method, path, reason] of cases) {
      expect(classifyMarketRequest(method, path, NOW_SEC), `${method} ${path}`).toEqual({ route: "front_door", reason });
    }
  });

  test("rejects malformed or out-of-contract queries to front_door other", () => {
    const invalid: readonly (readonly [string, string])[] = [
      ["POST", "/api/bars?symbol=005930&venue=combined&period=1m"],
      ["GET", "/api/bars?symbol=005930&period=1m"],
      ["GET", "/api/bars?symbol=IDX:001&venue=combined&period=1m"],
      ["GET", "/api/bars?symbol=005930&venue=combined&period=2m"],
      ["GET", "/api/bars?symbol=005930&venue=combined&period=1m&limit=1001"],
      ["GET", "/api/bars?symbol=005930&venue=combined&period=1m&limit=0"],
      ["GET", "/api/symbols/IDX:001/trades"],
      ["GET", "/api/symbols/IDX:001/order-book"],
      ["GET", "/api/symbols/IDX:001/day-summary"],
      ["GET", "/api/symbols/IDX:001/krx-close"],
      ["GET", "/api/symbols/IDX:001/fundamentals"],
      ["GET", "/api/symbols/005930/trades?limit=0"],
      ["GET", "/api/symbols/005930/trades?limit=501"],
      ["GET", "/api/symbols/005930/trades?pages=0"],
      ["GET", "/api/symbols/005930/trades?pages=31"],
      ["GET", "/api/symbols/005930/program-trades?pages=0"],
      ["GET", "/api/symbols/005930/program-trades?pages=31"],
      ["GET", "/api/symbols/005930/program-trades?cursor="],
      ["GET", `/api/symbols/005930/program-trades?cursor=${"k".repeat(341)}`],
      ["GET", "/api/symbols/005930/foreign-holdings?from=2026-11-10&to=2026-11-09"],
      ["GET", "/api/symbols/005930/foreign-holdings?from=2026-02-31&to=2026-03-01"],
      ["GET", "/api/symbols/005930/investor-days?from=2026-11-01&to=2026-11-09&unit=invalid"],
      ["GET", "/api/kiwoom-themes?periodDays=0"],
      ["GET", "/api/kiwoom-themes?periodDays=100"],
      ["GET", "/api/kiwoom-themes/TOOLONGCODE?periodDays=1"],
      ["POST", "/api/news?date=2026-11-09"],
      ["POST", "/api/news/article?date=2026-11-09&seq=1&pressCode=01&categoryCode=10"],
      ["GET", "/api/ui-state"],
    ];
    for (const [method, path] of invalid) {
      expect(classifyMarketRequest(method, path, NOW_SEC), `${method} ${path}`).toEqual({ route: "front_door", reason: "other" });
    }
  });

  test("parses regular query param and enables regularHours only for combined and krx", () => {
    expect(classifyMarketRequest("GET", "/api/bars?symbol=005930&venue=combined&period=1m&regular=1", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 500, regularHours: true },
    });
    expect(classifyMarketRequest("GET", "/api/bars?symbol=005930&venue=krx&period=D&regular=true", NOW_SEC)).toEqual({
      route: "direct",
      query: { type: "bars", symbol: "005930", venue: "krx", period: "D", before: null, limit: 500, regularHours: true },
    });
    for (const path of [
      "/api/bars?symbol=005930&venue=combined&period=1m&regular=0",
      "/api/bars?symbol=005930&venue=combined&period=1m&regular=false",
      "/api/bars?symbol=005930&venue=nxt&period=1m&regular=1",
      "/api/bars?symbol=IDX:001&period=D&regular=1",
    ]) {
      const decision = classifyMarketRequest("GET", path, NOW_SEC);
      expect(decision.route).toBe("direct");
      if (decision.route === "direct") expect("regularHours" in decision.query).toBe(false);
    }
    expect(classifyMarketRequest("GET", "/api/bars?symbol=005930&venue=combined&period=1m&regular=yes", NOW_SEC)).toEqual({
      route: "front_door",
      reason: "other",
    });
  });
});
