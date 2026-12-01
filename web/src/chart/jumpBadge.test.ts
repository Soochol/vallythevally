import { describe, expect, test } from "vitest";
import {
  jumpBadgeEqual,
  jumpBadgeExtraCount,
  jumpBadgeLabel,
  jumpBadgeNotes,
  jumpBadgeShortDate,
  jumpBadgeTooltipLines,
  UNADJUSTED_NOTE,
  type JumpBadgeState,
} from "./jumpBadge";

const baseState: JumpBadgeState = {
  date: "2026-10-28",
  viewingDate: "2026-10-28",
  receiving: false,
  unadjustedDays: [],
  compareHidden: false,
};

describe("jumpBadge", () => {
  test("짧은 날짜와 칩 라벨을 만든다", () => {
    expect(jumpBadgeShortDate("2026-10-28")).toBe("10-28");
    expect(jumpBadgeShortDate("10-28")).toBe("10-28");
    expect(jumpBadgeLabel(baseState)).toBe("과거 10-28");
  });

  test("부가 상태 개수와 상세 툴팁 줄을 계산한다", () => {
    expect(jumpBadgeExtraCount(baseState)).toBe(0);
    expect(jumpBadgeNotes(baseState)).toEqual(["실시간 멈춤"]);
    expect(jumpBadgeTooltipLines(baseState)).toEqual([
      { text: "실시간 멈춤 · 오늘 기준 수정주가" },
    ]);

    const full: JumpBadgeState = {
      date: "2026-10-28",
      viewingDate: "2026-10-22",
      receiving: true,
      unadjustedDays: ["2026-10-20", "2026-10-21"],
      compareHidden: true,
    };
    expect(jumpBadgeExtraCount(full)).toBe(3);
    expect(jumpBadgeNotes(full)).toEqual(["실시간 멈춤", "받는 중", "비교 숨김"]);
    expect(jumpBadgeTooltipLines(full)).toEqual([
      { text: "실시간 멈춤 · 오늘 기준 수정주가" },
      { text: "화면 오른쪽 끝 · 2026-10-22" },
      { text: "과거 분봉 받는 중" },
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
