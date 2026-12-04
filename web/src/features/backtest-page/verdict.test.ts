import { expect, test } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { judgeV1, terrainOfSweep, VERDICT_THRESHOLDS } from "./verdict";

const BASE_METRICS: BacktestResult["metrics"] = {
  startEquity: 100_000_000,
  endEquity: 160_000_000,
  totalReturn: 0.6,
  cagr: 0.25,
  maxDrawdown: 0.1,
  sharpe: 1.5,
  sortino: 2.0,
  trades: 120,
  openTrades: 0,
  winRate: 0.55,
  payoffRatio: 1.5,
  profitFactor: 1.6,
  averageBarsHeld: 8,
  calmar: 2.5,
  volatility: 0.16,
  exposure: 0.6,
  turnover: 4,
  positions: 120,
  positionWinRate: 0.55,
  expectancy: 500_000,
  averageReturn: 0.015,
  sqn: 2.5,
  averageWin: 900_000,
  averageLoss: 400_000,
  bestTrade: 0.18,
  worstTrade: -0.07,
  maxConsecutiveLosses: 3,
  longestDrawdownBars: 20,
  recoveryBars: 10,
  monthlyWinRate: 0.65,
};

function makeEquity(count: number, isRate: number, oosRate: number) {
  const split = Math.floor(count * VERDICT_THRESHOLDS.oosSplitRatio);
  const points = [];
  let eq = 100_000_000;
  let peak = eq;
  for (let i = 0; i < count; i++) {
    const day = new Date(Date.UTC(2022, 0, 3) + i * 7 * 86_400_000).toISOString().slice(0, 10);
    if (i > 0) eq *= 1 + (i <= split ? isRate : oosRate);
    if (eq > peak) peak = eq;
    points.push({ date: day, equity: eq, drawdown: peak > 0 ? (peak - eq) / peak : 0 });
  }
  return points;
}

function makeColumns(count: number, profits: number[], bearProfit = 100_000): BacktestResult["columns"] {
  return {
    reasons: ["signal", "stop_loss"],
    returnPct: profits.map((p) => (p / 10_000_000) * 100),
    profit: profits.map((p, i) => (i % 5 === 0 ? bearProfit : p)),
    barsHeld: Array(count).fill(5),
    mfePct: Array(count).fill(4),
    maePct: Array(count).fill(-2),
    reason: Array(count).fill(0),
    regime: Array.from({ length: count }, (_, i) => (i % 5 === 0 ? -1 : 1)),
    codes: ["005930"],
    code: Array(count).fill(0),
    entryDay: Array(count).fill(20240102),
    entryMinute: Array(count).fill(0),
    stopLossPct: 8,
    closed: count,
  };
}

function makeResult(overrides: Partial<BacktestResult> = {}): BacktestResult {
  const equity = makeEquity(100, 0.005, 0.0045);
  const ghost = equity.map((p, i) => ({ ...p, equity: p.equity * (1 + 0.0005 * i) }));
  const totalReturn = (equity.at(-1)!.equity - equity[0]!.equity) / equity[0]!.equity;
  return {
    generation: 7,
    name: "시험 전략",
    period: "1D",
    firstDay: equity[0]!.date,
    lastDay: equity.at(-1)!.date,
    stocks: 2400,
    survivorsOnly: true,
    delisted: 2,
    badges: [{ kind: "approximate", series: "market_cap", message: "근사값" }],
    params: [60, 2.0],
    metrics: { ...BASE_METRICS, totalReturn, endEquity: equity.at(-1)!.equity },
    equity,
    ghost,
    monthly: [],
    trades: [],
    tradeCount: 120,
    elapsedMs: 120,
    benchmark: {
      index: "kospi",
      name: "코스피",
      fromDay: equity[0]!.date,
      equity: equity.map((p, i) => ({ date: p.date, equity: 100_000_000 * (i === 50 ? 0.8 : 1), drawdown: i === 50 ? 0.2 : 0 })),
      totalReturn: 0.05,
      cagr: 0.025,
      excessReturn: 0.55,
      alpha: 0.04,
      beta: 0.8,
      correlation: 0.5,
      trackingError: 0.12,
      informationRatio: 0.4,
      upCapture: 0.9,
      downCapture: 0.4,
    },
    columns: makeColumns(120, Array(120).fill(500_000), 100_000),
    ...overrides,
  };
}

test("문턱값 표는 계획서 기준값으로 고정돼 있다", () => {
  expect(VERDICT_THRESHOLDS).toEqual({
    oosSplitRatio: 0.7,
    oosKeepOk: 0.6,
    oosKeepWarn: 0.3,
    terrainNearRange: 0.22,
    terrainShareOk: 0.75,
    terrainShareWarn: 0.5,
    costRetentionOk: 0.75,
    costRetentionWarn: 0.5,
    sampleOk: 100,
    sampleWarn: 30,
    focusTopN: 5,
    focusShareOk: 0.35,
    focusShareWarn: 0.6,
    bearLossRatioOk: 0.4,
    bearLossRatioWarn: 0.85,
  });
});

test("6개 신호가 모두 좋음이면 생존 편향이 있어도 신호등은 통과이고 자료 한계에 따로 적는다", () => {
  const terrain = { plateauShare: 0.875, closeCount: 7, neighborCount: 8, bestLabel: "n 60 · mult 2" };
  const report = judgeV1(makeResult(), terrain);
  expect(report.light).toBe("ok");
  expect(report.quadrant?.kind).toBe("edge");
  expect(report.signals.map((s) => [s.key, s.tone])).toEqual([
    ["oos", "ok"],
    ["terrain", "ok"],
    ["cost", "ok"],
    ["sample", "ok"],
    ["focus", "ok"],
    ["bear", "ok"],
  ]);
  expect(report.signals.find((s) => s.key === "oos")?.approximate).toBe(true);
  expect(report.signals.find((s) => s.key === "cost")?.approximate).toBe(true);
  expect(report.signals.find((s) => s.key === "sample")?.approximate).toBe(false);
  expect(report.limits.some((c) => c.key === "survivors")).toBe(true);
});

test("표본 크기·수익 쏠림·하락장 방어는 문턱값에 따라 좋음·주의·위험으로 갈린다", () => {
  const warnSample = judgeV1(makeResult({ columns: makeColumns(50, Array(50).fill(500_000)) }));
  expect(warnSample.signals.find((s) => s.key === "sample")?.tone).toBe("warn");
  expect(warnSample.light).toBe("warn");

  const badSample = judgeV1(makeResult({ columns: makeColumns(12, Array(12).fill(500_000)) }));
  expect(badSample.signals.find((s) => s.key === "sample")?.tone).toBe("bad");
  expect(badSample.light).toBe("bad");

  const concentrated = Array.from({ length: 120 }, (_, i) => (i < 5 ? 10_000_000 : 100_000));
  const badFocus = judgeV1(makeResult({ columns: makeColumns(120, concentrated) }));
  expect(badFocus.signals.find((s) => s.key === "focus")?.tone).toBe("bad");

  const badBear = judgeV1(makeResult({ columns: makeColumns(120, Array(120).fill(500_000), -1_000_000) }));
  expect(badBear.signals.find((s) => s.key === "bear")?.tone).toBe("bad");
});

test("2×2 판정 지도는 표본 밖 유지와 파라미터 지형을 네 칸으로 교차 판정한다", () => {
  const flat = { plateauShare: 0.875, closeCount: 7, neighborCount: 8, bestLabel: "x 60" };
  const cliff = { plateauShare: 0.25, closeCount: 2, neighborCount: 8, bestLabel: "x 60" };

  const collapsedEquity = makeEquity(100, 0.006, -0.002);
  const collapsedGhost = collapsedEquity.map((p) => ({ ...p }));
  const collapsed = makeResult({ equity: collapsedEquity, ghost: collapsedGhost });

  expect(judgeV1(makeResult(), flat).quadrant?.kind).toBe("edge");
  expect(judgeV1(makeResult(), cliff).quadrant?.kind).toBe("lucky");
  expect(judgeV1(collapsed, flat).quadrant?.kind).toBe("regime");
  expect(judgeV1(collapsed, cliff).quadrant?.kind).toBe("overfit");
  expect(judgeV1(makeResult(), null).quadrant).toBeNull();
});

test("스윕 격자에서 둘레 고원 비율을 계산한다", () => {
  const cell = (cagr: number): BacktestResult["metrics"] => ({ ...BASE_METRICS, cagr });
  const x = { id: 0, label: "n", values: [40, 60, 80] };
  const y = { id: 1, label: "k", values: [1.5, 2.0, 2.5] };
  const plateauGrid = [
    [cell(0.19), cell(0.20), cell(0.19)],
    [cell(0.20), cell(0.21), cell(0.20)],
    [cell(0.19), cell(0.10), cell(0.19)],
  ];
  const flat = terrainOfSweep(plateauGrid, "cagr", x, y);
  expect(flat?.closeCount).toBe(7);
  expect(flat?.neighborCount).toBe(8);
  expect(flat?.plateauShare).toBeCloseTo(7 / 8, 5);

  const cliffGrid = [
    [cell(0.05), cell(0.05), cell(0.05)],
    [cell(0.05), cell(0.30), cell(0.05)],
    [cell(0.05), cell(0.05), cell(0.05)],
  ];
  const cliff = terrainOfSweep(cliffGrid, "cagr", x, y);
  expect(cliff?.closeCount).toBe(0);
  expect(cliff?.plateauShare).toBe(0);
});
