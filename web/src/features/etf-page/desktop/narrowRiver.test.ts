import { expect, test } from "vitest";
import { type FlowFund, moneyRiver } from "./moneyRiver";
import { FUND_ROW, fundsOfTheme, narrowBranches } from "./narrowRiver";

const EOK = 1e8;
const SPAN = { from: 0, to: 0 };

const fund = (code: string, theme: string, eok: number, domestic = true): FlowFund => ({ code, name: `${theme} ${code}`, theme, domestic, dailyWon: [eok * EOK], holdings: [] });

const FUNDS = [fund("A", "반도체", 300), fund("B", "반도체", 500), fund("C", "반도체", -100), fund("D", "은행", 200), fund("E", "미국", 400, false)];

test("묶음을 펼치면 같은 쪽으로 움직인 ETF만 큰 순서로 나온다", () => {
  expect(fundsOfTheme(FUNDS, "반도체", "in", SPAN).map(({ code, won }) => [code, won / EOK])).toEqual([["B", 500], ["A", 300]]);
  expect(fundsOfTheme(FUNDS, "반도체", "out", SPAN).map(({ code }) => code)).toEqual(["C"]);
});

test("묶음 줄은 금액이 큰 순서이고 기둥에서 나온 물줄기를 빈틈없이 나눈다", () => {
  const [inflow] = narrowBranches(moneyRiver(FUNDS, [], SPAN), null, 0);
  expect(inflow!.rows.map(({ node }) => node.name)).toEqual(["반도체", "미국", "은행"]);
  const poured = inflow!.rows.map(({ node, stubTop }) => [stubTop, stubTop + (node.won / inflow!.won) * inflow!.stub] as const);
  expect(poured[0]![0]).toBeCloseTo(inflow!.stubTop);
  expect(poured[1]![0]).toBeCloseTo(poured[0]![1]);
  expect(poured[2]![1]).toBeCloseTo(inflow!.stubTop + inflow!.stub);
});

test("펼친 묶음 아래 줄은 ETF 줄 높이만큼 밀린다", () => {
  const branches = moneyRiver(FUNDS, [], SPAN);
  const [closed] = narrowBranches(branches, null, 0);
  const [opened] = narrowBranches(branches, closed!.rows[0]!.node.id, 2);
  expect(opened!.rows[1]!.bandTop - closed!.rows[1]!.bandTop).toBe(2 * FUND_ROW);
  expect(opened!.height - closed!.height).toBe(2 * FUND_ROW);
});
