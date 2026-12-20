import { expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import { draftOf } from "../screen-dialog/screenForm";
import {
  checkPastDraft,
  checkPastScreen,
  clampPastRange,
  defaultPastRange,
  formatPastDayHeading,
  groupPastRowsByDay,
  isRangeOverTwoYears,
  minPastStartFor,
  PAST_MINUTE_REASON,
  PAST_QUOTE_REASON,
  PAST_RANK_REASON,
  sortPastRows,
} from "./pastEligibility";

const baseScreen = (patch: Partial<Screen> = {}): Screen => ({
  id: "s1",
  name: "테스트",
  markets: [],
  exclude: [],
  conditions: [],
  ...patch,
});

test("종목 상태 제외 7종은 막지 않고 skippedExcludes에 순서대로 중복 없이 모으고, 종류 제외는 통과시킨다", () => {
  const checked = checkPastScreen(baseScreen({
    exclude: [
      "etf",
      "spac",
      "preferred",
      "managed",
      "investment_caution_alert",
      "investment_warning",
      "investment_danger",
      "investment_caution",
      "short_term_overheated",
      "trading_halted",
      "managed",
      "trading_halted",
    ],
  }));
  expect(checked.blocks).toHaveLength(0);
  expect(checked.skippedExcludes).toEqual([
    "managed",
    "investment_caution_alert",
    "investment_warning",
    "investment_danger",
    "investment_caution",
    "short_term_overheated",
    "trading_halted",
  ]);
});

test("일봉·주봉·월봉 조건은 통과시키고, 순위·호가·분봉 조건은 각각 정해진 이유로 막으며 시가총액은 근사 대상으로 표시한다", () => {
  const target = baseScreen({
    conditions: [
      { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
      { kind: "rank", by: "traded_value", within: 30 },
      { kind: "quote_wall", period: "5m", recentBars: 1, side: "ask", basis: "same", test: "reach", minWallWon: null },
      { kind: "quote_totals", period: "5m", recentBars: 1, mode: "buy_dominant", minRatio: null, minTotalWon: null },
      { kind: "new_high", period: "W", recentBars: 1, field: "high", n: 52 },
      { kind: "new_high", period: "M", recentBars: 1, field: "high", n: 12 },
      { kind: "new_high", period: "10m", recentBars: 1, field: "high", n: 20 },
      { kind: "market_cap", min: 100_000_000_000, max: null },
    ],
  });
  for (const checked of [checkPastScreen(target), checkPastDraft(draftOf(target))]) {
    expect(checked.conditionReasons.has(0)).toBe(false);
    expect(checked.conditionReasons.get(1)).toBe(PAST_RANK_REASON);
    expect(checked.conditionReasons.get(2)).toBe(PAST_QUOTE_REASON);
    expect(checked.conditionReasons.get(3)).toBe(PAST_QUOTE_REASON);
    expect(checked.conditionReasons.has(4)).toBe(false);
    expect(checked.conditionReasons.has(5)).toBe(false);
    expect(checked.conditionReasons.get(6)).toBe(PAST_MINUTE_REASON);
    expect(checked.conditionReasons.has(7)).toBe(false);
    expect(checked.marketCapConditionIndices.has(7)).toBe(true);
    expect(checked.blocks).toHaveLength(4);
  }
});

test("기본 과거 기간은 6개월·1년·2년을 계산하고 2년 초과 여부를 판정·클램프한다", () => {
  expect(defaultPastRange("2026-12-18", "6m")).toEqual({ from: "2026-06-19", to: "2026-12-18", preset: "6m" });
  expect(defaultPastRange("2026-12-18", "1y")).toEqual({ from: "2025-12-19", to: "2026-12-18", preset: "1y" });
  expect(defaultPastRange("2026-12-18", "2y")).toEqual({ from: "2024-12-19", to: "2026-12-18", preset: "2y" });
  expect(isRangeOverTwoYears("2024-12-18", "2026-12-18")).toBe(false);
  expect(isRangeOverTwoYears("2024-12-17", "2026-12-18")).toBe(true);
  expect(clampPastRange("2023-01-01", "2026-12-18")).toEqual({ from: "2024-12-18", to: "2026-12-18" });
  expect(clampPastRange("2026-12-20", "2026-12-18")).toEqual({ from: "2026-12-18", to: "2026-12-18" });
});

test("윤일(2024-02-29) 끝일의 최소 시작일은 2022-03-01이고 2022-02-28은 2년 초과로 판정한다", () => {
  expect(minPastStartFor("2024-02-29")).toBe("2022-03-01");
  expect(isRangeOverTwoYears(minPastStartFor("2024-02-29"), "2024-02-29")).toBe(false);
  expect(isRangeOverTwoYears("2022-02-28", "2024-02-29")).toBe(true);
});

test("날짜 묶음 머리글과 과거 결과 정렬·묶기가 동작한다", () => {
  expect(formatPastDayHeading("2026-11-18", "2026")).toBe("11월 18일 (수)");
  expect(formatPastDayHeading("2025-12-19", "2026")).toBe("2025년 12월 19일 (금)");

  const rows: ScreenerHistoryRow[] = [
    { symbol: "000660", name: "SK하이닉스", day: "2026-11-17", close: 200000, changeRate: 5.0, tradedMillionWon: 80000 },
    { symbol: "005930", name: "삼성전자", day: "2026-11-18", close: 71000, changeRate: 2.0, tradedMillionWon: 90000 },
    { symbol: "035420", name: "NAVER", day: "2026-11-18", close: 190000, changeRate: -1.0, tradedMillionWon: 40000 },
  ];
  const byDay = sortPastRows(rows, "day_desc");
  expect(byDay.map((r) => `${r.symbol}@${r.day}`)).toEqual(["005930@2026-11-18", "035420@2026-11-18", "000660@2026-11-17"]);
  const groups = groupPastRowsByDay(byDay);
  expect(groups.map((g) => [g.day, g.rows.length])).toEqual([["2026-11-18", 2], ["2026-11-17", 1]]);
  expect(sortPastRows(rows, "change_rate_desc").map((r) => r.symbol)).toEqual(["000660", "005930", "035420"]);
});
