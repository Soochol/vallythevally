import { expect, test } from "vitest";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { type FundFigures, sortFoundFunds } from "./fundSearch";

const fund = (name: string, netFlow5dWon: number | null): EtfFundSummary => ({
  code: name,
  name,
  issuer: "",
  style: "active",
  picksStocks: true,
  benchmark: "",
  holdingsCount: 1,
  top5WeightBps: 0,
  effectiveHoldings: 1,
  status: { source: "collected", holdingsAsOf: "2026-11-18", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
  recentActivity: null,
  latestAumWon: null,
  netFlow5dWon,
});

const FUNDS = [fund("가", null), fund("나", 5), fund("다", -3)];
const FIGURES: FundFigures = { activity: { state: "pending" }, activityDays: 5, marketCapWon: { state: "ready", byFund: new Map([["다", 10]]) } };

test.each([
  ["flow_in", ["나", "다", "가"]],
  ["flow_out", ["다", "나", "가"]],
  ["cap", ["다", "가", "나"]],
  ["activity", ["가", "나", "다"]],
] as const)("%s 정렬은 값을 모르는 ETF를 맨 뒤에 둔다", (sort, order) => {
  expect(sortFoundFunds(FUNDS, sort, FIGURES).map((entry) => entry.name)).toEqual(order);
});

test("많이 바꾼 순서는 종목을 고르는 ETF를 지수를 따라가는 ETF보다 앞에 둔다", () => {
  const index = { ...fund("지수", null), picksStocks: false };
  const activity = new Map([
    ["지수", { code: "지수", name: "지수", bought: 30, sold: 30 }],
    ["가", { code: "가", name: "가", bought: 1, sold: 0 }],
  ]);
  const figures: FundFigures = { ...FIGURES, activity: { state: "ready", byFund: activity } };
  expect(sortFoundFunds([index, fund("가", null)], "activity", figures).map((entry) => entry.name)).toEqual(["가", "지수"]);
});
