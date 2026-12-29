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
