import { describe, expect, test } from "vitest";
import {
  calendarMonthGrid,
  canStepNextMonth,
  dayInterval,
  formatKstDate,
  parseKstDate,
  reachesIntradayYear,
  shiftCalendarMonth,
  stepTradingWeekday,
} from "./jumpDate";

describe("parseKstDate와 formatKstDate", () => {
  test("유효한 날짜의 연·월·일·요일을 파싱하고 다시 포맷한다", () => {
    expect(parseKstDate("2026-11-09")).toEqual({ year: 2026, month: 11, day: 9, dow: 1 });
    expect(parseKstDate("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29, dow: 4 });
    expect(formatKstDate(2026, 1, 5)).toBe("2026-01-05");
  });

  test("존재하지 않는 달력 날짜나 잘못된 형식은 null이다", () => {
    expect(parseKstDate("2026-02-29")).toBeNull();
    expect(parseKstDate("2026-02-30")).toBeNull();
    expect(parseKstDate("2026-04-31")).toBeNull();
    expect(parseKstDate("2026-13-01")).toBeNull();
    expect(parseKstDate("2026-00-10")).toBeNull();
    expect(parseKstDate("2026-1-5")).toBeNull();
    expect(parseKstDate("invalid")).toBeNull();
  });
});

describe("stepTradingWeekday", () => {
  test("평일 사이 이동은 하루씩 옮긴다", () => {
    expect(stepTradingWeekday("2026-11-10", -1)).toBe("2026-11-09");
    expect(stepTradingWeekday("2026-11-10", 1)).toBe("2026-11-11");
  });

  test("주말을 건너뛰어 월요일에서 이전은 금요일, 금요일에서 다음은 월요일이다", () => {
    expect(stepTradingWeekday("2026-11-09", -1)).toBe("2026-11-06");
    expect(stepTradingWeekday("2026-11-06", 1)).toBe("2026-11-09");
    expect(stepTradingWeekday("2026-11-08", -1)).toBe("2026-11-06");
    expect(stepTradingWeekday("2026-11-07", 1)).toBe("2026-11-09");
  });

  test("연·월 경계와 윤년을 넘겨서도 정확히 이동한다", () => {
    expect(stepTradingWeekday("2026-01-01", -1)).toBe("2025-12-31");
    expect(stepTradingWeekday("2024-03-01", -1)).toBe("2024-02-29");
    expect(stepTradingWeekday("2026-03-02", -1)).toBe("2026-02-27");
  });
});

describe("dayInterval", () => {
  test("한국 자정부터 다음 날 한국 자정까지의 일봉 구간을 만든다", () => {
    const interval = dayInterval("2026-11-09");
    expect(interval).toEqual({
      start: Date.parse("2026-11-09T00:00:00+09:00") / 1000,
      end: Date.parse("2026-11-10T00:00:00+09:00") / 1000,
      period: "D",
    });
  });
});

describe("calendarMonthGrid", () => {
  test("일~토 7열 그리드 앞뒤 빈 칸과 주말·미래 비활성, 오늘·선택 표시를 만든다", () => {
    const grid = calendarMonthGrid(2026, 11, "2026-11-19", "2026-11-12");
    expect(grid.year).toBe(2026);
    expect(grid.month).toBe(11);
    expect(grid.cells.length % 7).toBe(0);
    expect(grid.cells[0]).toMatchObject({ date: "2026-11-01", day: 1, disabled: true, reason: "weekend" });
    expect(grid.cells[1]).toMatchObject({ date: "2026-11-02", day: 2, disabled: false, reason: null });
    expect(grid.cells[11]).toMatchObject({ date: "2026-11-12", day: 12, disabled: false, isSelected: true, isToday: false });
    expect(grid.cells[18]).toMatchObject({ date: "2026-11-19", day: 19, disabled: false, isToday: true, isSelected: false });
    expect(grid.cells[19]).toMatchObject({ date: "2026-11-20", day: 20, disabled: true, reason: "future" });
    expect(grid.cells.at(-1)).toBeNull();
  });

  test("1일이 수요일인 달은 앞에 null 3개를 채운다", () => {
    const grid = calendarMonthGrid(2026, 4, "2026-11-19", null);
    expect(grid.cells.slice(0, 3)).toEqual([null, null, null]);
    expect(grid.cells[3]).toMatchObject({ date: "2026-04-01", day: 1, disabled: false });
    expect(grid.cells.length % 7).toBe(0);
  });
});

describe("shiftCalendarMonth와 canStepNextMonth", () => {
  test("연도 경계를 넘어 월을 이동한다", () => {
    expect(shiftCalendarMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftCalendarMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftCalendarMonth(2026, 6, -1)).toEqual({ year: 2026, month: 5 });
    expect(shiftCalendarMonth(2026, 6, 1)).toEqual({ year: 2026, month: 7 });
  });

  test("오늘이 속한 달까지만 다음 달로 넘어갈 수 있다", () => {
    expect(canStepNextMonth(2026, 10, "2026-11-19")).toBe(true);
    expect(canStepNextMonth(2026, 11, "2026-11-19")).toBe(false);
    expect(canStepNextMonth(2025, 12, "2026-01-05")).toBe(true);
    expect(canStepNextMonth(2026, 1, "2026-01-05")).toBe(false);
  });
});

describe("reachesIntradayYear", () => {
  test.each([
    ["2025-12-01", true],
    ["2026-01-05", true],
    ["2026-01-06", false],
    ["2026-02-02", false],
  ])("2026-12-26에 가장 이른 봉이 %s이면 %s", (oldest, reached) => {
    expect(reachesIntradayYear(oldest, "2026-12-26")).toBe(reached);
  });
});
