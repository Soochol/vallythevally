import { expect, test } from "vitest";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { emptyGrid, metricText, shades, verdict, type Grid } from "./sensitivity";

const base: BacktestMetrics = { startEquity: 1, endEquity: 1, totalReturn: 0, cagr: 0, maxDrawdown: 0.1, sharpe: 0, sortino: null, trades: 1, openTrades: 0, winRate: null, payoffRatio: null, profitFactor: null, averageBarsHeld: null, calmar: null, volatility: null, exposure: null, turnover: null, positions: 1, positionWinRate: null, expectancy: null, averageReturn: null, sqn: null, averageWin: null, averageLoss: null, bestTrade: null, worstTrade: null, maxConsecutiveLosses: 0, longestDrawdownBars: 0, recoveryBars: null, monthlyWinRate: null };
const at = (cagr: number): BacktestMetrics => ({ ...base, cagr });
const X = { id: 0, label: "빠른 선", values: [3, 5, 7] };
const Y = { id: 1, label: "손절", values: [4, 8, 12] };

function grid(rows: number[][]): Grid {
  return rows.map((row) => row.map(at));
}

test("둘레가 가장 좋은 칸과 비슷하면 고원, 떨어지면 봉우리라고 말한다", () => {
  const plateau = verdict(grid([[0.1, 0.18, 0.19], [0.1, 0.19, 0.2], [0.1, 0.18, 0.19]]), "cagr", X, Y);
  expect(plateau).toMatchObject({ x: 2, y: 1, kind: "plateau" });
  expect(plateau!.text).toBe("가장 좋은 칸(빠른 선 7 · 손절 8) 둘레도 비슷합니다. 값이 조금 바뀌어도 성과가 유지될 가능성이 큽니다.");
  const peak = verdict(grid([[0.01, 0.02, 0.01], [0.02, 0.3, 0.02], [0.01, 0.02, 0.01]]), "cagr", X, Y);
  expect(peak).toMatchObject({ x: 1, y: 1, kind: "peak" });
  expect(peak!.text).toContain("가장 좋은 칸(빠른 선 5 · 손절 8)만 두드러지고");
});

test("MDD는 작을수록 좋은 칸이고, 칸이 하나뿐이면 판정하지 않는다", () => {
  const rows: Grid = [[{ ...base, maxDrawdown: 0.3 }, { ...base, maxDrawdown: 0.05 }, { ...base, maxDrawdown: 0.31 }]];
  expect(verdict(rows, "mdd", X, null)).toMatchObject({ x: 1, y: 0, kind: "peak" });
  const lonely = emptyGrid(3, 3);
  lonely[0]![0] = at(0.1);
  expect(verdict(lonely, "cagr", X, Y)).toBeNull();
  expect(metricText("mdd", 0.25)).toBe("−25%");
  expect(metricText("sharpe", 1.234)).toBe("1.23");
});

test("수익률 칸의 방향 색은 값의 부호를 따르고 진하기는 크기를 따른다", () => {
  expect(shades(grid([[0.04, 0.2, 0.4]]), "cagr")[0]).toEqual([{ level: 1, dir: "up" }, { level: 2, dir: "up" }, { level: 4, dir: "up" }]);
  expect(shades(grid([[-0.1, 0, 0.05]]), "cagr")[0]).toEqual([{ level: 4, dir: "down" }, { level: 1, dir: "flat" }, { level: 2, dir: "up" }]);
});

test("부호가 없는 MDD 칸은 방향 색 없이 크기만 칠한다", () => {
  const cells: Grid = [[{ ...base, maxDrawdown: 0.1 }, { ...base, maxDrawdown: 0.4 }]];
  expect(shades(cells, "mdd")[0]).toEqual([{ level: 1, dir: "size" }, { level: 4, dir: "size" }]);
});
