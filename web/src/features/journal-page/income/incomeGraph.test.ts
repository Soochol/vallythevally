import { expect, test } from "vitest";
import { incomeGraph, smoothPath } from "./incomeGraph";
import type { IncomeUnit } from "./incomeModel";

const unit = (key: string, dailyPnl: readonly number[], heldName: string | null = null): IncomeUnit => ({
  key,
  start: key,
  end: key,
  buy: 0,
  sell: 0,
  cost: 0,
  pnl: dailyPnl.reduce((sum, pnl) => sum + pnl, 0),
  count: 1,
  costEstimated: false,
  dailyPnl,
  heldName,
});

test("칸마다 쌓인 수익이 앞 칸에 이어지고 마지막 값이 끝점이다", () => {
  const graph = incomeGraph([unit("a", [100, -40]), unit("b", [-90])], 284, 300);
  expect(graph.slots.map(({ x, width, total }) => [x, width, total])).toEqual([[0, 100, 60], [100, 100, -30]]);
  expect(graph.end).toMatchObject({ x: 200, value: -30 });
  expect(graph.zeroY).toBeGreaterThan(graph.top);
  expect(graph.zeroY).toBeLessThan(graph.bottom);
});

test("칸 안에서 오르내린 날도 최고점으로 짚는다", () => {
  const { peaks } = incomeGraph([unit("a", [100, -40]), unit("b", [-90])], 284, 300);
  expect(peaks).toEqual([{ x: 50, y: 20, value: 100, above: true }]);
});

test("보유는 판 매매의 선과 나눠 끝점까지 잇는다", () => {
  const graph = incomeGraph([unit("a", [100]), unit("held", [50], "A")], 284, 300);
  expect(graph.line).toMatch(/100\.0 \S+$/);
  expect(graph.heldLine).toMatch(/^M100\.0 .*L200\.0 20\.0$/);
  expect(incomeGraph([unit("a", [100])], 284, 300).heldLine).toBe("");
});

test("칸이 좁으면 이름을 건너뛰고 넓으면 칸마다 이름과 금액을 적는다", () => {
  const many = Array.from({ length: 40 }, (_, index) => unit(String(index), [1]));
  const narrow = incomeGraph(many, 884, 300);
  expect(narrow.amounts).toBe(false);
  expect(narrow.slots.filter(({ named }) => named).length).toBeLessThan(16);
  const wide = incomeGraph(many.slice(0, 5), 884, 300);
  expect(wide.amounts).toBe(true);
  expect(wide.slots.every(({ named }) => named)).toBe(true);
});

test("곡선은 값이 꺾이는 점을 넘어 부풀지 않는다", () => {
  const path = smoothPath([{ x: 0, y: 50 }, { x: 30, y: 10 }, { x: 60, y: 50 }]);
  const heights = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => Number(match[2]));
  expect(Math.min(...heights)).toBe(10);
  expect(Math.max(...heights)).toBe(50);
  expect(smoothPath([])).toBe("");
});
