import { expect, test } from "vitest";
import type { EtfRiver } from "../../../api/generated/EtfRiver";
import { flowFunds, moneyRiver, sum } from "./moneyRiver";
import { layoutMoneyRiver } from "./riverLayout";
import { nodeDays, nodeParts } from "./riverTipModel";

const EOK = 1e8;
const stocks = ["가", "나", "다", "라", "마"].map((name, index) => ({ code: String(index), name, usualTradedWon: null }));
const holdings = [3000, 2500, 2000, 1000, 500].map((weightBps, stock) => ({ stock, weightBps }));
const dates = Array.from({ length: 25 }, (_, index) => `2026-12-${String(index + 1).padStart(2, "0")}`);
const daily = (...last: number[]) => [...Array<number>(25 - last.length).fill(-EOK), ...last.map((won) => won * EOK)];
const river = {
  dates,
  stocks,
  funds: [
    { code: "A", name: "KODEX 반도체", inCatalog: true, dailyWon: daily(-20, 120), holdings },
    { code: "B", name: "TIGER 반도체", inCatalog: true, dailyWon: daily(-10, -30), holdings },
  ],
} as unknown as EtfRiver;
const span = { from: 23, to: 24 };
const funds = flowFunds(river, "themes", null);
const layout = layoutMoneyRiver(moneyRiver(funds, stocks, span), 1600);
const source = { funds, stocks, dates, span };

test("날짜 막대는 마지막 20일이고, 고른 기간의 합은 마디의 금액과 같다", () => {
  for (const node of [...layout.nodes.values()].filter(({ rest }) => !rest)) {
    const days = nodeDays(node, source);
    expect(days).toHaveLength(20);
    expect(days.at(-1)!.date).toBe("2026-12-25");
    expect(Math.abs(sum(days.filter((day) => day.inSpan).map((day) => day.won)))).toBeCloseTo(node.won, 0);
  }
});

test("고른 날이 앞이면 있는 날까지만 보이고, 나머지를 묶은 마디에는 막대가 없다", () => {
  const node = layout.nodes.get("in:2:A")!;
  expect(nodeDays(node, { ...source, span: { from: 24, to: 24 } }).filter((day) => day.inSpan)).toHaveLength(1);
  expect(nodeDays({ ...node, rest: true }, source)).toEqual([]);
});

test("갈라진 곳은 큰 셋만 이름을 보이고 남은 금액은 마지막에 묶는다", () => {
  const node = layout.nodes.get("in:2:A")!;
  const parts = nodeParts(node, layout);
  expect(parts.map(({ name, won }) => [name, Math.round(won / EOK)])).toEqual([["가", 30], ["나", 25], ["다", 20], ["그 밖의 종목", 25]]);
  expect(sum(parts.map(({ won }) => won))).toBeCloseTo(node.won, 0);
  expect(nodeParts(layout.nodes.get("in:3:0")!, layout).map(({ name }) => name)).toEqual(["KODEX 반도체"]);
});
