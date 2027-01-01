import { describe, expect, it } from "vitest";
import { canUseUnit, defaultUnitOf, FLOW_PERIODS, FLOW_UNITS, indexRateOver, isShortOf, receivedPeriodLabel, turnoverBars, turnoverPeriodOf, type FlowPeriod, type FlowUnit } from "./flowPeriod";

const day = (date: string, tradeValueEok: number) => ({ date, tradeValueEok });

describe("flowPeriod", () => {
  it("모든 9개 기간의 허용 단위와 기본 단위가 규칙과 같다", () => {
    const expected: Record<FlowPeriod, readonly FlowUnit[]> = {
      today: ["day"],
      "5": ["day"],
      "10": ["day"],
      "20": ["day"],
      "60": ["day", "week"],
      "120": ["day", "week"],
      "1y": ["day", "week", "month"],
      "3y": ["week", "month"],
      "5y": ["week", "month"],
    };
    for (const period of FLOW_PERIODS) {
      const allowed = FLOW_UNITS.filter((unit) => canUseUnit(period, unit));
      expect(allowed, period).toEqual(expected[period]);
      expect(defaultUnitOf(period), period).toBe(expected[period][0]);
    }
  });

  it("받은 날이 기간에 못 미치면 기간 이름 대신 받은 날수를 말한다", () => {
    expect(receivedPeriodLabel("5y", 60)).toBe("60일");
    expect(receivedPeriodLabel("120", 60)).toBe("60일");
    expect(isShortOf("60", 58)).toBe(false);
    expect(receivedPeriodLabel("5y", 1_230)).toBe("5년");
    expect(receivedPeriodLabel("1y", 0)).toBe("1년");
    expect(receivedPeriodLabel("1y", null)).toBe("1년");
    expect(receivedPeriodLabel("today", null)).toBe("오늘");
  });

  it("월 막대는 달마다 하루 평균이다", () => {
    const days = [day("2026-10-29", 100), day("2026-10-30", 300), day("2026-11-02", 500)];
    expect(turnoverBars(days, "month", false)).toEqual([
      { from: "2026-10-29", to: "2026-10-30", averageEok: 200 },
      { from: "2026-11-02", to: "2026-11-02", averageEok: 500 },
    ]);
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

  it("막대의 지수 등락률은 그 막대 바로 앞 거래일 종가와 견준다", () => {
    const closes = [
      { date: "2026-11-06", close: 100 },
      { date: "2026-11-09", close: 110 },
      { date: "2026-11-10", close: 99 },
    ];
    const over = (from: string, to: string) => indexRateOver({ from, to, averageEok: 1 }, closes);
    expect(over("2026-11-09", "2026-11-09")).toBeCloseTo(10);
    expect(over("2026-11-10", "2026-11-10")).toBeCloseTo(-10);
    expect(over("2026-11-09", "2026-11-10")).toBeCloseTo(-1);
    expect(over("2026-11-06", "2026-11-06")).toBeNull();
    expect(over("2026-11-11", "2026-11-11")).toBeNull();
  });
});
