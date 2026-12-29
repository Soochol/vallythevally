import { expect, test } from "vitest";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { largestEtfCodes } from "./etfSuggestions";

const fund = (code: string, latestAumWon: number | null): EtfFundSummary => ({
  code, name: code, issuer: "운용사", style: "passive", picksStocks: false, benchmark: "지수", holdingsCount: 1, top5WeightBps: 10_000, effectiveHoldings: 1,
  status: { source: "collected", holdingsAsOf: "2026-11-17", lastAttemptAt: 0, refreshFailed: false, holdingsUpdatedAt: null }, recentActivity: null, latestAumWon, netFlow5dWon: null,
});

test("순자산이 큰 ETF부터 놓고 순자산을 모르면 받은 순서를 지킨다", () => {
  expect(largestEtfCodes([fund("A", null), fund("B", 10), fund("C", 30), fund("D", null)])).toEqual(["C", "B", "A", "D"]);
});

test("ETF는 20개까지만 제안한다", () => {
  expect(largestEtfCodes(Array.from({ length: 25 }, (_, i) => fund(String(i), null)))).toHaveLength(20);
});
