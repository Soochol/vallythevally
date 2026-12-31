import { expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { type SampleWhaleTrade, whaleSummaryOf } from "../../test/whaleSummary";
import { buildWhaleDaySummaries, rankWhales, toWhaleDaySummary, whaleRankRow, whaleRowsInOrder } from "./whaleModel";

const sample = (overrides: Partial<WhaleEvent>): WhaleEvent => ({
  id: 1,
  at: 1_764_205_200,
  symbol: "005930",
  side: "buy",
  price: 78_000,
  quantity: 1_000,
  amountWon: 100_000_000,
  ...overrides,
});

const summaryOf = (overrides: Partial<WhaleStockSummary>): WhaleStockSummary => ({
  symbol: "005930",
  buyCount: 1,
  sellCount: 0,
  buyWon: 100_000_000,
  sellWon: 0,
  netWon: 100_000_000,
  maxBuyWon: 100_000_000,
  maxSellWon: 0,
  lastPrice: 78_000,
  lastAt: 1_764_205_200,
  tiers: [],
  ...overrides,
});

const book = (trades: Readonly<Record<string, readonly SampleWhaleTrade[]>>): ReadonlyMap<SymbolCode, WhaleStockSummary> =>
  new Map(Object.entries(trades).map(([symbol, list]) => [symbol, whaleSummaryOf(symbol, list)]));

const DAY = book({
  "000660": [{ at: 10, signedWon: 300_000_000 }, { at: 20, signedWon: 60_000_000 }, { at: 40, signedWon: -50_000_000 }],
  "005930": [25, 26, 27, 28].map((at) => ({ at, signedWon: 50_000_000 })),
  "035420": [{ at: 12, signedWon: -120_000_000 }, { at: 22, signedWon: -60_000_000 }],
  "005380": [{ at: 50, signedWon: 49_999_999 }],
});

test("고른 기준 금액의 합계만 쓰고 그 금액에 닿은 체결이 없는 종목은 값이 없다", () => {
  expect(whaleRankRow(DAY.get("000660")!, 10_000_000)).toEqual({ symbol: "000660", netWon: 310_000_000, dayWon: 310_000_000, buyCount: 2, sellCount: 1, lastAt: 40 });
  expect(whaleRankRow(DAY.get("000660")!, 100_000_000)).toEqual({ symbol: "000660", netWon: 300_000_000, dayWon: 300_000_000, buyCount: 1, sellCount: 0, lastAt: 10 });
  expect(whaleRankRow(DAY.get("000660")!, 500_000_000)).toBeNull();
  expect(whaleRankRow(DAY.get("005380")!, 50_000_000)).toBeNull();
});

test("순매수는 큰 순매수부터, 순매도는 큰 순매도부터 세우고 횟수 정렬은 매수와 매도 횟수를 더한다", () => {
  const symbols = (...args: Parameters<typeof rankWhales>) => rankWhales(...args).map((row) => row.symbol);
  expect(symbols(DAY, 50_000_000, "buy", "net")).toEqual(["000660", "005930"]);
  expect(symbols(DAY, 50_000_000, "buy", "count")).toEqual(["005930", "000660"]);
  expect(symbols(DAY, 10_000_000, "buy", "net")).toEqual(["000660", "005930", "005380"]);
  expect(symbols(DAY, 100_000_000, "buy", "net")).toEqual(["000660"]);
  expect(symbols(DAY, 50_000_000, "sell", "net")).toEqual(["035420"]);
  expect(symbols(DAY, 500_000_000, "sell", "net")).toEqual([]);
});

test("최근 금액으로 세우면 하루 부호와 상관없이 최근에 산 종목이 순매수에 오르고 거른 종목은 빠진다", () => {
  const recent: Readonly<Record<string, number>> = { "035420": 70_000_000, "000660": -10_000_000, "005930": 20_000_000 };
  const wonOf = (symbol: SymbolCode) => recent[symbol] ?? 0;
  const rows = rankWhales(DAY, 50_000_000, "buy", "net", { wonOf });
  expect(rows.map((row) => [row.symbol, row.netWon, row.dayWon])).toEqual([["035420", 70_000_000, -180_000_000], ["005930", 20_000_000, 200_000_000]]);
  expect(rankWhales(DAY, 50_000_000, "buy", "net", { wonOf, keeps: (row) => row.dayWon > 0 }).map((row) => row.symbol)).toEqual(["005930"]);
});

test("잡아 둔 순서는 값과 부호가 바뀌어도 그대로이고 합계가 사라진 종목만 빠진다", () => {
  const rows = whaleRowsInOrder(DAY, 50_000_000, ["035420", "005930", "005380", "000660"]);
  expect(rows.map((row) => [row.symbol, row.netWon])).toEqual([["035420", -180_000_000], ["005930", 200_000_000], ["000660", 310_000_000]]);
});

test("당일 누적 요약은 매수 비중을 계산하고 서버 요약이 없을 때 체결로 폴백한다", () => {
  const fromServer = toWhaleDaySummary(
    summaryOf({ buyCount: 8, sellCount: 2, buyWon: 800_000_000, sellWon: 200_000_000, netWon: 600_000_000 }),
  );
  expect(fromServer.totalCount).toBe(10);
  expect(fromServer.totalWon).toBe(1_000_000_000);
  expect(fromServer.buyPct).toBe(80);

  const fallback = toWhaleDaySummary(undefined, sample({ side: "sell", amountWon: 150_000_000 }));
  expect(fallback.buyCount).toBe(0);
  expect(fallback.sellCount).toBe(1);
  expect(fallback.netWon).toBe(-150_000_000);
  expect(fallback.buyPct).toBe(0);
});

test("buildWhaleDaySummaries는 미변경 종목의 WhaleDaySummary 참조를 그대로 유지한다", () => {
  const s1 = summaryOf({ symbol: "005930", buyCount: 2, buyWon: 200_000_000, netWon: 200_000_000 });
  const s2 = summaryOf({ symbol: "000660", buyCount: 1, buyWon: 150_000_000, netWon: 150_000_000 });
  const s2Updated = summaryOf({ symbol: "000660", buyCount: 2, buyWon: 350_000_000, netWon: 350_000_000 });

  const first = buildWhaleDaySummaries(new Map<SymbolCode, WhaleStockSummary>([["005930", s1], ["000660", s2]]), []);
  const second = buildWhaleDaySummaries(new Map<SymbolCode, WhaleStockSummary>([["005930", s1], ["000660", s2Updated]]), []);

  expect(second.get("005930")).toBe(first.get("005930"));
  expect(second.get("000660")).not.toBe(first.get("000660"));
  expect(second.get("000660")?.buyCount).toBe(2);
});
