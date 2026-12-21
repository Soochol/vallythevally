import { expect, test } from "vitest";
import { TickMarkType } from "lightweight-charts";
import { formatBarTime, formatKstClock, formatTickMark, fromChartTime, isRegularHours, isRegularHoursBar, isRegularTradeTime, kstDateChanges, toChartTime } from "./time";

// 2026-11-06 00:00 KST = 2026-11-05 15:00 UTC
const nov6Kst = Date.UTC(2026, 10, 6) / 1000 - 32400;

test("차트 시각은 KST 벽시계를 UTC로 읽게 9시간을 더한다", () => {
  expect(toChartTime(nov6Kst)).toBe(Date.UTC(2026, 10, 6) / 1000);
  expect(fromChartTime(toChartTime(nov6Kst))).toBe(nov6Kst);
});

test("일·주·월봉은 KST 날짜만 쓴다", () => {
  expect(formatBarTime(nov6Kst, "D")).toBe("2026-11-06");
  expect(formatBarTime(nov6Kst, "W")).toBe("2026-11-06");
  expect(formatBarTime(nov6Kst, "M")).toBe("2026-11-06");
});

test("분봉은 KST 날짜와 시각을 쓴다", () => {
  expect(formatBarTime(nov6Kst + 19 * 3600 + 55 * 60, "5m")).toBe("2026-11-06 19:55");
});

test("KST 자정 직전 UTC 시각도 한국 날짜로 읽는다", () => {
  // 2026-11-06 23:59 UTC = 2026-11-07 08:59 KST
  const t = Date.UTC(2026, 10, 6, 23, 59) / 1000;
  expect(formatBarTime(t, "D")).toBe("2026-11-07");
  expect(formatKstClock(t)).toBe("08:59");
});

test("분봉 눈금은 하루 안에서 HH:mm, 날짜가 바뀌면 날짜다", () => {
  const at = (h: number, m: number) => toChartTime(nov6Kst + h * 3600 + m * 60);
  expect(formatTickMark(at(9, 5), TickMarkType.Time, "5m")).toBe("09:05");
  expect(formatTickMark(at(19, 55), TickMarkType.TimeWithSeconds, "1m")).toBe("19:55");
  expect(formatTickMark(at(8, 0), TickMarkType.DayOfMonth, "5m")).toBe("11-06");
  expect(formatTickMark(at(8, 0), TickMarkType.Month, "60m")).toBe("2026-11");
  expect(formatTickMark(at(8, 0), TickMarkType.Year, "60m")).toBe("2026");
});

test("KST 이른 아침 분봉(UTC로는 전날)도 한국 시각으로 쓴다", () => {
  // 2026-11-06 08:00 KST = 2026-11-05 23:00 UTC
  expect(formatTickMark(toChartTime(nov6Kst + 8 * 3600), TickMarkType.DayOfMonth, "1m")).toBe("11-06");
  expect(formatTickMark(toChartTime(nov6Kst + 8 * 3600), TickMarkType.Time, "1m")).toBe("08:00");
});

test("일·주·월봉 눈금은 라이브러리 기본을 쓴다", () => {
  expect(formatTickMark(toChartTime(nov6Kst), TickMarkType.DayOfMonth, "D")).toBeNull();
  expect(formatTickMark(toChartTime(nov6Kst), TickMarkType.Month, "M")).toBeNull();
});


test("분기봉·연봉은 분봉 날짜 표시와 눈금을 쓰지 않는다", () => {
  for (const period of ["Q", "Y"] as const) {
    expect(formatBarTime(nov6Kst, period)).toBe("2026-11-06");
    expect(formatTickMark(toChartTime(nov6Kst), TickMarkType.Month, period)).toBeNull();
  }
});

test("날짜가 바뀌는 봉은 이틀 넘게 걸친 분봉에서 각 날의 첫 봉만이고 맨 처음 봉은 빠진다", () => {
  const minute = (day: number, h: number, m: number) => ({ t: nov6Kst + day * 86400 + h * 3600 + m * 60 });
  const bars = [minute(0, 9, 0), minute(0, 9, 5), minute(0, 15, 30), minute(1, 9, 0), minute(1, 9, 5), minute(3, 8, 0), minute(3, 19, 55)];
  expect(kstDateChanges(bars)).toEqual([3, 5]);
});

test("한국 시각 자정 앞뒤의 두 봉은 UTC로 같은 날이어도 다른 날이다", () => {
  const before = Date.UTC(2026, 10, 6, 14, 59) / 1000;
  const after = Date.UTC(2026, 10, 6, 15, 0) / 1000;
  expect(kstDateChanges([{ t: before }, { t: after }])).toEqual([1]);
  const utcMidnight = Date.UTC(2026, 10, 7, 0, 0) / 1000;
  expect(kstDateChanges([{ t: utcMidnight - 60 }, { t: utcMidnight }])).toEqual([]);
});

test("봉이 0개나 1개면 날짜가 바뀌는 봉이 없다", () => {
  expect(kstDateChanges([])).toEqual([]);
  expect(kstDateChanges([{ t: nov6Kst }])).toEqual([]);
});

test("정규장 판정은 KST 09:00~15:30만 참이고 UTC 날짜 경계를 넘어도 한국 시각을 따른다", () => {
  const kst = (h: number, m: number) => nov6Kst + h * 3600 + m * 60;
  expect(isRegularHours(kst(8, 59))).toBe(false);
  expect(isRegularHours(kst(9, 0))).toBe(true);
  expect(isRegularHours(kst(12, 0))).toBe(true);
  expect(isRegularHours(kst(15, 30))).toBe(true);
  expect(isRegularHours(kst(15, 31))).toBe(false);
  expect(isRegularHours(kst(19, 59))).toBe(false);
  expect(isRegularHours(Date.UTC(2026, 10, 6, 23, 59) / 1000)).toBe(false);
  expect(isRegularHours(Date.UTC(2026, 10, 7, 0, 0) / 1000)).toBe(true);
  expect(isRegularHours(Date.UTC(2026, 10, 6, 15, 0) / 1000)).toBe(false);
});

test("정규장 체결 시각 판정은 KST 09:00:00~15:30:59만 참이다", () => {
  const kst = (h: number, m: number, s = 0) => nov6Kst + h * 3600 + m * 60 + s;
  expect(isRegularTradeTime(kst(8, 30, 0))).toBe(false);
  expect(isRegularTradeTime(kst(8, 59, 59))).toBe(false);
  expect(isRegularTradeTime(kst(9, 0, 0))).toBe(true);
  expect(isRegularTradeTime(kst(15, 30, 0))).toBe(true);
  expect(isRegularTradeTime(kst(15, 30, 59))).toBe(true);
  expect(isRegularTradeTime(kst(15, 31, 0))).toBe(false);
  expect(isRegularTradeTime(kst(15, 35, 0))).toBe(false);
  expect(isRegularTradeTime(kst(18, 0, 0))).toBe(false);
});

test("개장 지연일(수능 10:00~16:30, 연초 10:00~15:30)은 넘긴 거래시간을 따른다", () => {
  const kst = (h: number, m: number, s = 0) => nov6Kst + h * 3600 + m * 60 + s;
  const csatHours = { openMinute: 600, closeMinute: 990 };
  const newYearHours = { openMinute: 600, closeMinute: 930 };

  expect(isRegularHours(kst(9, 0), csatHours)).toBe(false);
  expect(isRegularHours(kst(9, 59), csatHours)).toBe(false);
  expect(isRegularHours(kst(10, 0), csatHours)).toBe(true);
  expect(isRegularHours(kst(15, 31), csatHours)).toBe(true);
  expect(isRegularHours(kst(16, 30), csatHours)).toBe(true);
  expect(isRegularHours(kst(16, 31), csatHours)).toBe(false);

  expect(isRegularTradeTime(kst(9, 0, 0), csatHours)).toBe(false);
  expect(isRegularTradeTime(kst(9, 59, 59), csatHours)).toBe(false);
  expect(isRegularTradeTime(kst(10, 0, 0), csatHours)).toBe(true);
  expect(isRegularTradeTime(kst(16, 30, 0), csatHours)).toBe(true);
  expect(isRegularTradeTime(kst(16, 30, 59), csatHours)).toBe(true);
  expect(isRegularTradeTime(kst(16, 31, 0), csatHours)).toBe(false);

  expect(isRegularHours(kst(9, 59), newYearHours)).toBe(false);
  expect(isRegularHours(kst(10, 0), newYearHours)).toBe(true);
  expect(isRegularHours(kst(15, 30), newYearHours)).toBe(true);
  expect(isRegularHours(kst(15, 31), newYearHours)).toBe(false);

  expect(isRegularTradeTime(kst(9, 59, 59), newYearHours)).toBe(false);
  expect(isRegularTradeTime(kst(10, 0, 0), newYearHours)).toBe(true);
  expect(isRegularTradeTime(kst(15, 30, 59), newYearHours)).toBe(true);
  expect(isRegularTradeTime(kst(15, 31, 0), newYearHours)).toBe(false);
});

test("장기 분봉 정규장 판정은 정규장과 겹치는 08시 봉을 포함하고 장 마감 이후 봉을 제외한다", () => {
  const kst = (h: number, m: number) => nov6Kst + h * 3600 + m * 60;
  const csatHours = { openMinute: 600, closeMinute: 990 };

  expect(isRegularHoursBar(kst(8, 0), 60)).toBe(false);
  expect(isRegularHoursBar(kst(9, 0), 60)).toBe(true);
  expect(isRegularHoursBar(kst(15, 0), 60)).toBe(true);
  expect(isRegularHoursBar(kst(16, 0), 60)).toBe(false);

  expect(isRegularHoursBar(kst(8, 0), 120)).toBe(true);
  expect(isRegularHoursBar(kst(10, 0), 120)).toBe(true);
  expect(isRegularHoursBar(kst(12, 0), 120)).toBe(true);
  expect(isRegularHoursBar(kst(14, 0), 120)).toBe(true);
  expect(isRegularHoursBar(kst(16, 0), 120)).toBe(false);

  expect(isRegularHoursBar(kst(8, 0), 240)).toBe(true);
  expect(isRegularHoursBar(kst(12, 0), 240)).toBe(true);
  expect(isRegularHoursBar(kst(16, 0), 240)).toBe(false);

  expect(isRegularHoursBar(kst(8, 0), 120, csatHours)).toBe(false);
  expect(isRegularHoursBar(kst(10, 0), 120, csatHours)).toBe(true);
  expect(isRegularHoursBar(kst(16, 0), 120, csatHours)).toBe(true);
  expect(isRegularHoursBar(kst(18, 0), 120, csatHours)).toBe(false);

  expect(isRegularHoursBar(kst(8, 0), 240, csatHours)).toBe(true);
  expect(isRegularHoursBar(kst(12, 0), 240, csatHours)).toBe(true);
  expect(isRegularHoursBar(kst(16, 0), 240, csatHours)).toBe(true);
});
