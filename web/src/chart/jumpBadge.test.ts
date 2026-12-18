import { describe, expect, test } from "vitest";
import {
  isPastViewPeriod,
  jumpBadgeDateParts,
  jumpBadgeEqual,
  jumpBadgeLabel,
  jumpBadgeShortDate,
  jumpBadgeTooltipLines,
  jumpBadgeWeekday,
  UNADJUSTED_NOTE,
  type JumpBadgeState,
} from "./jumpBadge";

const baseState: JumpBadgeState = {
  date: "2026-10-28",
  viewingDate: "2026-10-28",
  receiving: false,
  returningToLive: false,
  unadjustedDays: [],
  compareHidden: false,
};

describe("jumpBadge", () => {
  test("과거 보기 지원 주기를 분봉과 일봉으로 판정한다", () => {
    expect(isPastViewPeriod("1m")).toBe(true);
    expect(isPastViewPeriod("5m")).toBe(true);
    expect(isPastViewPeriod("60m")).toBe(true);
    expect(isPastViewPeriod("D")).toBe(true);
    expect(isPastViewPeriod("W")).toBe(false);
    expect(isPastViewPeriod("M")).toBe(false);
    expect(isPastViewPeriod("Q")).toBe(false);
    expect(isPastViewPeriod("Y")).toBe(false);
  });

  test("연도와 요일을 포함한 날짜 조각과 라벨을 만든다", () => {
    expect(jumpBadgeShortDate("2026-10-28")).toBe("10-28");
    expect(jumpBadgeShortDate("10-28")).toBe("10-28");
    expect(jumpBadgeWeekday("2024-12-03")).toBe("화");
    expect(jumpBadgeWeekday("2026-10-28")).toBe("수");
    expect(jumpBadgeWeekday("invalid")).toBeNull();
    expect(jumpBadgeDateParts("2024-12-03")).toEqual({
      full: "2024-12-03",
      compact: "24.12.03",
      narrow: "12.03",
      weekday: "화",
    });
    expect(jumpBadgeLabel(baseState)).toBe("2026-10-28 수");
    expect(jumpBadgeLabel({ ...baseState, date: "2024-12-03" })).toBe("2024-12-03 화");
  });

  test("상세 툴팁 줄을 일반화된 문구로 계산한다", () => {
    expect(jumpBadgeTooltipLines(baseState)).toEqual([
      { text: "실시간 멈춤 · 오늘 기준 수정주가" },
    ]);

    const full: JumpBadgeState = {
      date: "2026-10-28",
      viewingDate: "2026-10-22",
      receiving: true,
      returningToLive: false,
      unadjustedDays: ["2026-10-20", "2026-10-21"],
      compareHidden: true,
    };
    expect(jumpBadgeTooltipLines(full)).toEqual([
      { text: "실시간 멈춤 · 오늘 기준 수정주가" },
      { text: "화면 오른쪽 끝 · 2026-10-22" },
      { text: "과거 봉 받는 중" },
      { text: "비교 종목 숨김" },
      { text: `${UNADJUSTED_NOTE} (2026-10-20, 2026-10-21)`, tone: "warning" },
    ]);
  });

  test("jumpBadgeEqual은 값이 같을 때만 true를 돌려준다", () => {
    expect(jumpBadgeEqual(null, null)).toBe(true);
    expect(jumpBadgeEqual(baseState, null)).toBe(false);
    expect(jumpBadgeEqual(null, baseState)).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState })).toBe(true);
    expect(jumpBadgeEqual(baseState, { ...baseState, date: "2026-10-27" })).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState, viewingDate: "2026-10-27" })).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState, viewingDate: null })).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState, receiving: true })).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState, returningToLive: true })).toBe(false);
    expect(jumpBadgeEqual(baseState, { ...baseState, compareHidden: true })).toBe(false);
    expect(
      jumpBadgeEqual(
        { ...baseState, unadjustedDays: ["2026-10-20"] },
        { ...baseState, unadjustedDays: ["2026-10-20"] },
      ),
    ).toBe(true);
    expect(
      jumpBadgeEqual(
        { ...baseState, unadjustedDays: ["2026-10-20"] },
        { ...baseState, unadjustedDays: ["2026-10-21"] },
      ),
    ).toBe(false);
  });
});
