import { expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import { draftOf } from "../screen-dialog/screenForm";
import {
  checkPastDraft,
  checkPastScreen,
  clampPastRange,
  defaultPastRange,
  detectPastPreset,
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
      { kind: "quote_ratio", period: "5m", recentBars: 1, test: { kind: "range", min: 1.5, max: null }, minTotalWon: null },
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
    expect(checked.conditionReasons.get(4)).toBe(PAST_QUOTE_REASON);
    expect(checked.conditionReasons.has(5)).toBe(false);
    expect(checked.conditionReasons.has(6)).toBe(false);
    expect(checked.conditionReasons.get(7)).toBe(PAST_MINUTE_REASON);
    expect(checked.conditionReasons.has(8)).toBe(false);
    expect(checked.marketCapConditionIndices.has(8)).toBe(true);
    expect(checked.blocks).toHaveLength(5);
    expect(checked.blocks.find((b) => b.target.kind === "condition" && b.target.index === 4)?.label).toBe("조건 5 (호가비)");
  }
});

const customAt = (period: ScreenPeriod): Screen["conditions"][number] => (
  { kind: "custom_indicator", period, recentBars: 3, indicatorId: "breakout", output: { from: "variable", name: "매수신호" }, test: { kind: "holds" } }
);

test("내 지표 조건은 일봉·주봉·월봉에서 다른 조건과 섞어 지난 날짜에 실행할 수 있다", () => {
  const target = baseScreen({
    conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 }, customAt("D"), customAt("W"), customAt("M")],
  });
  for (const checked of [checkPastScreen(target), checkPastDraft(draftOf(target))]) {
    expect(checked.blocks).toEqual([]);
    expect([...checked.conditionReasons]).toEqual([]);
  }
});

test("분봉 내 지표 조건은 다른 분봉 조건과 같은 이유와 이름으로 지난 날짜 실행을 막는다", () => {
  const target = baseScreen({ conditions: [customAt("D"), customAt("5m")] });
  for (const checked of [checkPastScreen(target), checkPastDraft(draftOf(target))]) {
    expect([...checked.conditionReasons]).toEqual([[1, PAST_MINUTE_REASON]]);
    expect(checked.blocks.map((b) => b.label)).toEqual(["조건 2 (5분봉)"]);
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

test("detectPastPreset은 가장 최근 관측일로 끝나는 6개월·1년·2년일 때만 프리셋을 돌려준다", () => {
  const maxDay = "2026-12-18";
  expect(detectPastPreset("2026-06-19", maxDay, maxDay)).toBe("6m");
  expect(detectPastPreset("2025-12-19", maxDay, maxDay)).toBe("1y");
  expect(detectPastPreset("2024-12-19", maxDay, maxDay)).toBe("2y");
  expect(detectPastPreset("2026-06-10", maxDay, maxDay)).toBeNull();
  expect(detectPastPreset("2025-06-19", "2026-06-18", maxDay)).toBeNull();
  expect(detectPastPreset("2025-12-19", "2026-12-17", maxDay)).toBeNull();
});

test("윤일(2024-02-29) 끝일의 최소 시작일은 2022-03-01이고 2022-02-28은 2년 초과로 판정한다", () => {
  expect(minPastStartFor("2024-02-29")).toBe("2022-03-01");
  expect(isRangeOverTwoYears(minPastStartFor("2024-02-29"), "2024-02-29")).toBe(false);
  expect(isRangeOverTwoYears("2022-02-28", "2024-02-29")).toBe(true);
});

test("과거 결과 정렬이 동작한다", () => {
  const rows: ScreenerHistoryRow[] = [
    { symbol: "000660", name: "SK하이닉스", day: "2026-11-17", close: 200000, changeRate: 5.0, tradedMillionWon: 80000 },
    { symbol: "005930", name: "삼성전자", day: "2026-11-18", close: 71000, changeRate: 2.0, tradedMillionWon: 90000 },
    { symbol: "035420", name: "NAVER", day: "2026-11-18", close: 190000, changeRate: -1.0, tradedMillionWon: 40000 },
  ];
  const byDay = sortPastRows(rows, "day_desc");
  expect(byDay.map((r) => `${r.symbol}@${r.day}`)).toEqual(["005930@2026-11-18", "035420@2026-11-18", "000660@2026-11-17"]);
  expect(sortPastRows(rows, "change_rate_desc").map((r) => r.symbol)).toEqual(["000660", "005930", "035420"]);
});
