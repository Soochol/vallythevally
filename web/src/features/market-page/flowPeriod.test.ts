import { describe, expect, it } from "vitest";
import { canUseUnit, turnoverBars, turnoverPeriodOf } from "./flowPeriod";

const day = (date: string, tradeValueEok: number) => ({ date, tradeValueEok });

describe("flowPeriod", () => {
  it("주 단위는 60일에서만 고른다", () => {
    expect(canUseUnit("60", "week")).toBe(true);
    expect(canUseUnit("20", "week")).toBe(false);
    expect(canUseUnit("today", "week")).toBe(false);
  });

  it("오늘을 고르면 거래대금은 최근 20일이다", () => {
    expect(turnoverPeriodOf("today")).toBe("20");
    expect(turnoverPeriodOf("60")).toBe("60");
  });

  it("주 막대는 합계가 아니라 하루 평균이다", () => {
    const days = [day("2026-11-05", 100), day("2026-11-06", 300), day("2026-11-09", 500)];
    expect(turnoverBars(days, "week", false)).toEqual([
      { from: "2026-11-05", to: "2026-11-06", averageEok: 200 },
      { from: "2026-11-09", to: "2026-11-09", averageEok: 500 },
    ]);
    expect(turnoverBars(days, "day", true).map((bar) => bar.averageEok)).toEqual([100, 300, 500]);
  });

  it("끝나지 않은 날은 그 주에 앞선 날이 있으면 주 평균에 넣지 않는다", () => {
    const tuesday = [day("2026-11-06", 300), day("2026-11-09", 500), day("2026-11-10", 20)];
    expect(turnoverBars(tuesday, "week", true).at(-1)).toEqual({ from: "2026-11-09", to: "2026-11-09", averageEok: 500 });
    expect(turnoverBars(tuesday, "week", false).at(-1)).toEqual({ from: "2026-11-09", to: "2026-11-10", averageEok: 260 });
    const monday = tuesday.slice(0, 2);
    expect(turnoverBars(monday, "week", true).at(-1)).toEqual({ from: "2026-11-09", to: "2026-11-09", averageEok: 500 });
    expect(turnoverBars(tuesday, "day", true)).toHaveLength(3);
  });
});
