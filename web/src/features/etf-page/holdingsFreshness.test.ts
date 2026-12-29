import { expect, test } from "vitest";
import type { EtfDataStatus } from "../../api/generated/EtfDataStatus";
import { catalogFreshness } from "./holdingsFreshness";

const fund = (holdingsAsOf: string, holdingsUpdatedAt: number | null, refreshFailed = false): { status: EtfDataStatus } => ({
  status: { source: "collected", holdingsAsOf, lastAttemptAt: 900, refreshFailed, holdingsUpdatedAt },
});

test("전체 날짜는 목록 순서와 상관없이 가장 최근 구성을 따른다", () => {
  expect(catalogFreshness([fund("2026-10-30", 999, true), fund("2026-12-28", 100), fund("2026-12-28", 200)])).toEqual({ asOf: "2026-12-28", updatedAt: 200, failed: false, olderFunds: 1 });
});

test("모든 ETF가 실패했을 때만 전체를 갱신 실패로 본다", () => {
  expect(catalogFreshness([fund("2026-12-28", null, true), fund("2026-12-28", null, true)])).toEqual({ asOf: "2026-12-28", updatedAt: null, failed: true, olderFunds: 0 });
  expect(catalogFreshness([])).toBeNull();
});
