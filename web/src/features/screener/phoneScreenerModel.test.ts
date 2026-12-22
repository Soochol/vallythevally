import { describe, expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { EOK } from "../../lib/screener";
import { draftOf } from "../screen-dialog/screenForm";
import {
  formatConditionLabel,
  formatConditionValue,
  formatExcludeSummary,
  formatMarketsSummary,
  formatScreenerRowSubtext,
  previewButtonLabel,
  summarizeConditionsLine,
} from "./phoneScreenerModel";

describe("phoneScreenerModel", () => {
  test("summarizeConditionsLine formats empty and multi-condition drafts concisely", () => {
    expect(summarizeConditionsLine([])).toBe("조건 없음 · 조건을 더해 보세요");

    const screen: Screen = {
      id: "s1",
      name: "신고가 돌파",
      markets: [],
      exclude: [],
      conditions: [
        { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
        {
          kind: "value_range",
          period: "D",
          recentBars: 1,
          field: "traded_value",
          min: 500 * EOK,
          max: null,
        },
      ],
    };
    const draft = draftOf(screen);
    expect(formatConditionLabel(draft.conditions[0]!)).toBe("60일 고가");
    expect(formatConditionValue(draft.conditions[0]!)).toBe("돌파");
    expect(formatConditionLabel(draft.conditions[1]!)).toBe("거래대금");
    expect(formatConditionValue(draft.conditions[1]!)).toBe("500억 이상");
    expect(summarizeConditionsLine(draft.conditions)).toBe(
      "60일 고가 돌파, 거래대금 500억 이상",
    );
  });

  test("formatConditionValue covers rank, ma, rsi, and minute conditions", () => {
    const screen: Screen = {
      id: "s2",
      name: "복합",
      markets: ["kospi"],
      exclude: ["etf", "preferred", "spac"],
      conditions: [
        { kind: "rank", by: "traded_value", within: 30 },
        { kind: "ma_alignment", period: "5m", recentBars: 1, method: "sma", lengths: [5, 20, 60], order: "bullish" },
        { kind: "rsi", period: "D", recentBars: 1, length: 14, test: { kind: "range", min: null, max: 30 } },
        { kind: "quote_ratio", period: "5m", recentBars: 1, test: { kind: "range", min: 1.5, max: 3 }, minTotalWon: null },
        { kind: "quote_ratio", period: "3m", recentBars: 1, test: { kind: "breakout", value: 1, direction: "down" }, minTotalWon: null },
        { kind: "quote_ratio", period: "5m", recentBars: 1, test: { kind: "range", min: 1.5, max: null }, minTotalWon: null, streak: 3 },
        { kind: "quote_ratio", period: "3m", recentBars: 1, test: { kind: "breakout", value: 1, direction: "up" }, minTotalWon: null, streak: 4 },
      ],
    };
    const draft = draftOf(screen);
    expect(formatConditionLabel(draft.conditions[0]!)).toBe("거래대금 순위");
    expect(formatConditionValue(draft.conditions[0]!)).toBe("30위 안");
    expect(formatConditionLabel(draft.conditions[1]!)).toBe("5분봉 이평 배열");
    expect(formatConditionValue(draft.conditions[1]!)).toBe("5·20·60 정배열");
    expect(formatConditionValue(draft.conditions[2]!)).toBe("30 이하");
    expect(formatConditionLabel(draft.conditions[3]!)).toBe("5분봉 호가비");
    expect(formatConditionValue(draft.conditions[3]!)).toBe("1.5~3배");
    expect(formatConditionLabel(draft.conditions[4]!)).toBe("3분봉 호가비");
    expect(formatConditionValue(draft.conditions[4]!)).toBe("1배 아래로");
    expect(formatConditionValue(draft.conditions[5]!)).toBe("1.5배 이상 · 3봉 연속");
    expect(formatConditionValue(draft.conditions[6]!)).toBe("1배 위로 · 4봉 연속");
    const emptyStreakLine = draft.conditions[5]!;
    if (emptyStreakLine.kind !== "quote_ratio") throw new Error("quote_ratio여야 한다");
    expect(formatConditionValue({ ...emptyStreakLine, streak: "" })).toBe("1.5배 이상");
    expect(formatMarketsSummary(draft.markets)).toBe("코스피");
    expect(formatMarketsSummary([])).toBe("코스피, 코스닥");
    expect(formatExcludeSummary([])).toBe("없음");
    expect(formatExcludeSummary(draft.exclude)).toBe("ETF, 우선주 외 1");
  });

  test("formatScreenerRowSubtext prioritizes active extra columns and falls back to tradedMillionWon", () => {
    const screen: Screen = {
      id: "s3",
      name: "테스트",
      markets: [],
      exclude: [],
      conditions: [{ kind: "rank", by: "traded_value", within: 50 }],
    };
    const row: ScreenerRow = {
      symbol: "005930",
      name: "삼성전자",
      close: 70_000,
      changeRate: 2.5,
      matchedDate: "2026-11-12",
      latestBarDate: "2026-11-12",
      provisional: false,
      tradedMillionWon: 120_000,
      programNetMillionWon: 1_500,
      whaleNetMillionWon: -800,
      ranks: { traded_value: 2, gain: 8 },
    };

    expect(formatScreenerRowSubtext(row, screen, ["rankTradedValue", "rankGain"], "2026-11-12")).toBe(
      "거래대금 순위 2위 · 상승률 순위 8위",
    );
    expect(formatScreenerRowSubtext(row, screen, ["programNetMillionWon", "whaleNetMillionWon"], "2026-11-12")).toBe(
      "프로그램 +15.0억 · 고래 −8.0억",
    );
    expect(formatScreenerRowSubtext(row, screen, [], "2026-11-12")).toBe("거래대금 1,200억");
  });

  test("previewButtonLabel reflects saving, loading, count, and fallback", () => {
    expect(previewButtonLabel({ loading: false, saving: true, count: 4 })).toBe("저장 중…");
    expect(previewButtonLabel({ loading: true, saving: false, count: 4 })).toBe("계산 중…");
    expect(previewButtonLabel({ loading: false, saving: false, count: 4 })).toBe("4종목 보기");
    expect(previewButtonLabel({ loading: false, saving: false, count: null })).toBe("결과 보기");
  });
});
