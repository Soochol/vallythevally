import { expect, test } from "vitest";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { alignEquity, formatSignedPercent, kpiChanges, metricRows } from "./compare";

const METRICS: BacktestMetrics = { startEquity: 1_000, endEquity: 1_200, totalReturn: 0.2, cagr: 0.1, maxDrawdown: 0.2, sharpe: 1, sortino: 1.5, trades: 100, openTrades: 0, winRate: 0.5, payoffRatio: 1.2, profitFactor: 1.3, averageBarsHeld: 5, calmar: 0.5, volatility: 0.2, exposure: 0.6, turnover: 4, positions: 90, positionWinRate: 0.45, expectancy: 2, averageReturn: 0.01, sqn: 1.1, averageWin: 10, averageLoss: 6, bestTrade: 0.3, worstTrade: -0.1, maxConsecutiveLosses: 4, longestDrawdownBars: 30, recoveryBars: 12, monthlyWinRate: 0.6 };

function result(points: Array<[string, number]>, metrics: Partial<BacktestMetrics> = {}): BacktestResult {
  return { generation: 1, name: "", period: "1D", firstDay: null, lastDay: null, stocks: 1, survivorsOnly: false, delisted: 0, badges: [], params: [], metrics: { ...METRICS, ...metrics }, equity: points.map(([date, equity]) => ({ date, equity, drawdown: 0 })), ghost: [], monthly: [], trades: [], tradeCount: 0, elapsedMs: 0, benchmark: null, columns: { reasons: [], returnPct: [], profit: [], barsHeld: [], mfePct: [], maePct: [], reason: [], regime: [], codes: [], code: [], entryDay: [], entryMinute: [], stopLossPct: null, closed: 0 } };
}

test("두 수익곡선은 날짜를 합친 축에 시작 = 100으로 맞추고 없는 날은 비운다", () => {
  const a = result([["2024-01-02", 1_000], ["2024-01-03", 1_100]]);
  const b = result([["2024-01-03", 2_000], ["2024-01-04", 3_000]], { startEquity: 2_000 });
  expect(alignEquity(a, b)).toEqual({ dates: ["2024-01-02", "2024-01-03", "2024-01-04"], a: [100, 110.00000000000001, null], b: [null, 100, 150] });
});

test("지표 차이 표는 A·B 값과 B − A를 보이고 MDD는 작을수록, 거래 수는 판정 없이 보인다", () => {
  const rows = metricRows(METRICS, { ...METRICS, totalReturn: 0.25, cagr: 0.08, maxDrawdown: 0.15, sharpe: 1.25, sortino: null, winRate: 0.5, positions: 1_340 });
  const by = Object.fromEntries(rows.map((row) => [row.key, row]));
  expect(by.total).toEqual({ key: "total", label: "총수익률", a: "20.0%", b: "25.0%", diff: "+5.0%p", verdict: "better" });
  expect(by.cagr).toMatchObject({ a: "10.0%", b: "8.0%", diff: "−2.0%p", verdict: "worse" });
  expect(by.mdd).toMatchObject({ a: "−20.0%", b: "−15.0%", diff: "+5.0%p", verdict: "better" });
  expect(by.sharpe).toMatchObject({ a: "1.00", b: "1.25", diff: "+0.25", verdict: "better" });
  expect(by.sortino).toMatchObject({ a: "1.50", b: "—", diff: "—", verdict: null });
  expect(by.win).toMatchObject({ diff: "±0.0%p", verdict: null });
  expect(by.trades).toMatchObject({ a: "90", b: "1,340", diff: "+1,250", verdict: null });
  expect(by.expectancy).toMatchObject({ a: "2원", b: "2원", diff: "±0원", verdict: null });
  expect(rows.map((row) => row.label)).toEqual(["총수익률", "한 해 수익률", "MDD", "샤프", "소르티노", "Calmar", "연 변동성", "승률", "손익비", "수익 팩터", "기대값", "거래 수"]);
});

test("조절기로 바뀐 KPI는 화면에 보이는 값 기준 화살표와 좋아졌는지를 낸다", () => {
  const before = { ...METRICS };
  const after = { ...METRICS, totalReturn: 0.25, maxDrawdown: 0.22 };
  const changes = kpiChanges(before, after);
  expect(changes.get("total")).toEqual({ text: "▲ +5.0%p", verdict: "better" });
  expect(changes.get("mdd")).toEqual({ text: "▼ −2.0%p", verdict: "worse" });
  expect(changes.has("sharpe")).toBe(false);
});

test("표시 자리수에서 같아지는 작은 변화에는 KPI 변화 표시를 붙이지 않는다", () => {
  const changes = kpiChanges(METRICS, { ...METRICS, totalReturn: METRICS.totalReturn + 0.00001, sharpe: (METRICS.sharpe ?? 0) + 0.001 });
  expect(changes.size).toBe(0);
});

test("KPI 변화는 표시 자리수로 반올림한 값끼리 비교해, 승률처럼 정수로 보이는 값이 그대로면 붙이지 않고 경계를 넘으면 보이는 차이를 쓴다", () => {
  const win = (v: number, total: number, sharpe: number) => ({ ...METRICS, positionWinRate: v, totalReturn: total, sharpe });
  expect(kpiChanges(win(0.5, 0.1, 1), win(0.502, 0.1, 1)).size).toBe(0);
  const crossed = kpiChanges(win(0.5, 0.2004, 1.004), win(0.5, 0.2006, 1.006));
  expect(crossed.get("total")?.text).toBe("▲ +0.1%p");
  expect(crossed.get("sharpe")?.text).toBe("▲ +0.01");
});

test("KPI 변화 판단은 화면 글자와 같은 toFixed 반올림을 써서 음수 경계와 부동소수 경계에서도 표시와 맞는다", () => {
  const at = (sharpe: number, total: number) => ({ ...METRICS, sharpe, totalReturn: total });
  expect(kpiChanges(at(-0.125, 0.0115), at(-0.126, 0.0114)).size).toBe(0);
  expect(kpiChanges(at(-0.125, 0.1), at(-0.124, 0.1)).get("sharpe")?.text).toBe("▲ +0.01");
});

test("부호 있는 퍼센트는 소수 둘째 자리까지 보이고 반올림해 0이면 ±를 붙인다", () => {
  expect([0.0052, -0.004, 0.00001, 0, null].map(formatSignedPercent)).toEqual(["+0.52%", "−0.40%", "±0.00%", "±0.00%", "—"]);
});
