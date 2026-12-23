import { describe, expect, it } from "vitest";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import { intradayChart } from "./cumulativeLines";
import { NO_FIGURES } from "./flowFigures";
import { intradayHeadline, periodHeadline } from "./flowStory";

const OPEN = Date.parse("2026-12-22T09:00:00+09:00") / 1000;

function chartOf(byMinute: readonly (readonly [minute: number, foreignEok: number])[]) {
  const points = byMinute.map(([minute, foreignEok]) => ({ at: OPEN + minute * 60, foreignEok: BigInt(foreignEok), individualEok: null, institutionEok: null, programEok: null }) satisfies MarketOverviewIntradayPoint);
  return intradayChart("2026-12-22", points, [])!;
}

describe("시간별 구획 제목", () => {
  it("최근 30분에 실제로 늘었을 때만 늘리고 있다고 말한다", () => {
    expect(intradayHeadline(chartOf([[0, -100], [30, -1_000], [60, -3_000]]), true)).toBe("외국인이 코스피에서 파는 금액을 늘리고 있습니다");
    expect(intradayHeadline(chartOf([[0, 100], [30, 1_000], [60, 3_000]]), true)).toBe("외국인이 코스피에서 사는 금액을 늘리고 있습니다");
  });

  it("한동안 그대로이거나 비교할 앞 값이 없으면 금액만 말한다", () => {
    expect(intradayHeadline(chartOf([[0, -100], [60, -3_000], [120, -3_000], [180, -3_000]]), true)).toBe("외국인이 코스피에서 3,000억 원어치를 팔았습니다");
    expect(intradayHeadline(chartOf([[300, -3_000]]), true)).toBe("외국인이 코스피에서 3,000억 원어치를 팔았습니다");
  });

  it("정규장이 아니면 끝까지 늘었어도 금액만 말한다", () => {
    expect(intradayHeadline(chartOf([[0, -100], [330, -2_000], [390, -3_000]]), false)).toBe("외국인이 코스피에서 3,000억 원어치를 팔았습니다");
  });

  it("가장 컸던 값에서 물러나면 줄었다고 말하고 0이면 말하지 않는다", () => {
    expect(intradayHeadline(chartOf([[0, -100], [30, -3_000], [60, -2_000]]), true)).toBe("외국인 순매도가 장중에 가장 컸던 값에서 줄었습니다");
    expect(intradayHeadline(chartOf([[0, -100], [30, 0]]), true)).toBeNull();
  });

  it("기간 제목은 실제로 받은 날수를 말한다", () => {
    const figures = { ...NO_FIGURES, foreign: -503_000, institution: 132_000, individual: 28_000 };
    expect(periodHeadline(figures, "5y", 60)).toBe("60일 동안 외국인이 코스피에서 50.3조 원어치를 팔았습니다");
    expect(periodHeadline(figures, "5y", 1_250)).toBe("5년 동안 외국인이 코스피에서 50.3조 원어치를 팔았습니다");
  });
});
