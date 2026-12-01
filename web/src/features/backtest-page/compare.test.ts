import { expect, test } from "vitest";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { alignEquity, metricRows } from "./compare";

const METRICS: BacktestMetrics = { startEquity: 1_000, endEquity: 1_200, totalReturn: 0.2, cagr: 0.1, maxDrawdown: 0.2, sharpe: 1, sortino: 1.5, trades: 100, openTrades: 0, winRate: 0.5, payoffRatio: 1.2, profitFactor: 1.3, averageBarsHeld: 5 };

function result(points: Array<[string, number]>, metrics: Partial<BacktestMetrics> = {}): BacktestResult {
  return { generation: 1, name: "", period: "1D", firstDay: null, lastDay: null, stocks: 1, survivorsOnly: false, delisted: 0, badges: [], params: [], metrics: { ...METRICS, ...metrics }, equity: points.map(([date, equity]) => ({ date, equity, drawdown: 0 })), ghost: [], monthly: [], trades: [], tradeCount: 0, elapsedMs: 0 };
}

test("두 수익곡선은 날짜를 합친 축에 시작 = 100으로 맞추고 없는 날은 비운다", () => {
  const a = result([["2024-01-02", 1_000], ["2024-01-03", 1_100]]);
  const b = result([["2024-01-03", 2_000], ["2024-01-04", 3_000]], { startEquity: 2_000 });
  expect(alignEquity(a, b)).toEqual({ dates: ["2024-01-02", "2024-01-03", "2024-01-04"], a: [100, 110.00000000000001, null], b: [null, 100, 150] });
});

test("지표 차이 표는 A·B 값과 B − A를 보이고 MDD는 작을수록, 거래 수는 판정 없이 보인다", () => {
  const rows = metricRows(METRICS, { ...METRICS, totalReturn: 0.25, cagr: 0.08, maxDrawdown: 0.15, sharpe: 1.25, sortino: null, winRate: 0.5, trades: 1_340 });
  const by = Object.fromEntries(rows.map((row) => [row.key, row]));
  expect(by.total).toEqual({ key: "total", label: "총수익률", a: "20.0%", b: "25.0%", diff: "+5.0%p", verdict: "better" });
  expect(by.cagr).toMatchObject({ a: "10.0%", b: "8.0%", diff: "−2.0%p", verdict: "worse" });
  expect(by.mdd).toMatchObject({ a: "-20.0%", b: "-15.0%", diff: "+5.0%p", verdict: "better" });
  expect(by.sharpe).toMatchObject({ a: "1.00", b: "1.25", diff: "+0.25", verdict: "better" });
  expect(by.sortino).toMatchObject({ a: "1.50", b: "—", diff: "—", verdict: null });
  expect(by.win).toMatchObject({ diff: "±0.0%p", verdict: null });
  expect(by.trades).toMatchObject({ a: "100", b: "1,340", diff: "+1,240", verdict: null });
  expect(rows.map((row) => row.label)).toEqual(["총수익률", "CAGR", "MDD", "샤프", "소르티노", "승률", "손익비", "수익 팩터", "거래 수"]);
});
