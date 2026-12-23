import { describe, expect, test } from "vitest";
import { parseAppPortMessage } from "../vault/engine/portProtocol";
import { classifyMarketRequest } from "./directMarketRoute";
import type { MarketQuery } from "./generated/MarketQuery";

const NOW_SEC = 1_794_214_800;

const PATHS: Readonly<Record<MarketQuery["type"], readonly string[]>> = {
  bars: [
    "/api/bars?symbol=005930&venue=combined&period=1m&limit=500",
    "/api/bars?symbol=005930&venue=krx&period=D&regular=1",
    "/api/bars?symbol=IDX:001&period=D&before=1700000000&limit=100",
  ],
  trades: ["/api/symbols/005930/trades", "/api/symbols/005930/trades?venue=krx&limit=500&pages=30&min_amount=1000000"],
  order_book: ["/api/symbols/005930/order-book?venue=nxt"],
  day_summary: ["/api/symbols/005930/day-summary"],
  krx_close: ["/api/symbols/005930/krx-close"],
  fundamentals: ["/api/symbols/005930/fundamentals"],
  program_trades: ["/api/symbols/005930/program-trades", "/api/symbols/005930/program-trades?pages=3", "/api/symbols/005930/program-trades?cursor=20261109%3Aa-B_1%3ANEXT%3A2"],
  foreign_holdings: ["/api/symbols/005930/foreign-holdings?from=2026-11-01&to=2026-11-09"],
  investor_net_shares: ["/api/symbols/005930/investor-net-shares?from=2026-11-01&to=2026-11-09"],
  investor_days: ["/api/symbols/005930/investor-days?from=2026-11-01&to=2026-11-09&unit=amount"],
  kiwoom_themes: ["/api/kiwoom-themes?periodDays=5"],
  kiwoom_theme_members: ["/api/kiwoom-themes/101?periodDays=5&venue=krx"],
};

describe("직결 조회는 주소에서 금고 입구까지 같은 모양이다", () => {
  test.each(Object.entries(PATHS).flatMap(([type, paths]) => paths.map((path) => [type, path] as const)))("%s %s", (type, path) => {
    const decision = classifyMarketRequest("GET", path, NOW_SEC);
    if (decision.route !== "direct") throw new Error(`정문으로 갔습니다: ${decision.reason}`);
    expect(decision.query.type).toBe(type);
    expect(parseAppPortMessage({ type: "market_query", id: 1, query: structuredClone(decision.query) })).toStrictEqual({ type: "market_query", id: 1, query: decision.query });
  });
});
