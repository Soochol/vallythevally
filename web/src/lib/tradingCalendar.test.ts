import { describe, expect, it } from "vitest";
import {
  calendarWithToday,
  isFuturesNightOpenForStartDate,
  isFuturesNightPollWindowKst,
  isTradingDate,
  isTradingNow,
  lastSessionDayAt,
  nextSessionStart,
  nextTradingDay,
  previousTradingDay,
  type TradingCalendar,
  tradingDaysBetween,
  WEEKDAY_CALENDAR,
} from "./tradingCalendar";
import { kstDayOfIsoDate } from "./kst";

const at = (iso: string): number => Date.parse(`${iso}+09:00`) / 1000;
const YEAR_END: TradingCalendar = { closedDays: ["20261225", "20261231", "20270101"], openOverrides: [] };
const SATURDAY_OPEN: TradingCalendar = { closedDays: ["20261114"], openOverrides: ["20261114"] };

describe("관측일", () => {
  it.each([
    ["평일", "2026-11-09", WEEKDAY_CALENDAR, true],
    ["토요일", "2026-11-14", WEEKDAY_CALENDAR, false],
    ["휴장일로 받은 평일", "2026-12-31", YEAR_END, false],
    ["휴일 개장일은 휴장일보다 앞선다", "2026-11-14", SATURDAY_OPEN, true],
    ["달력이 덮지 않는 옛 날짜는 요일로 정한다", "2019-05-01", YEAR_END, true],
  ])("%s", (_, date, calendar, expected) => {
    expect(isTradingDate(date, calendar)).toBe(expected);
  });

  it("서버가 알린 오늘은 오늘 하루만 바꾼다", () => {
    const now = at("2026-11-18T10:00:00");
    const closed = calendarWithToday({ closedDays: [], openOverrides: ["20261118"] }, now, true);
    expect(isTradingDate("2026-11-18", closed)).toBe(false);
    expect(isTradingDate("2026-11-19", closed)).toBe(true);
    expect(isTradingDate("2026-11-14", calendarWithToday(WEEKDAY_CALENDAR, at("2026-11-14T10:00:00"), false))).toBe(true);
    expect(calendarWithToday(YEAR_END, now, undefined)).toBe(YEAR_END);
  });

  it("앞뒤 관측일은 주말과 휴장일을 건너뛴다", () => {
    expect(nextTradingDay(kstDayOfIsoDate("2026-12-30"), YEAR_END)).toBe(kstDayOfIsoDate("2027-01-04"));
    expect(previousTradingDay(kstDayOfIsoDate("2027-01-04"), YEAR_END)).toBe(kstDayOfIsoDate("2026-12-30"));
  });

  it("두 날짜 사이의 관측일 수는 휴장일을 세지 않는다", () => {
    expect(tradingDaysBetween("2026-12-24", "2026-12-28", YEAR_END)).toBe(1);
    expect(tradingDaysBetween("2026-12-30", "2027-01-04", YEAR_END)).toBe(1);
    expect(tradingDaysBetween("2026-12-24", "2026-12-24", YEAR_END)).toBe(0);
  });
});

describe("장이 열리는 시각", () => {
  it.each([
    ["2026-11-06T07:30:00", "2026-11-06T08:00:00", WEEKDAY_CALENDAR],
    ["2026-11-06T20:30:00", "2026-11-09T08:00:00", WEEKDAY_CALENDAR],
    ["2026-11-07T12:00:00", "2026-11-09T08:00:00", WEEKDAY_CALENDAR],
    ["2026-11-09T20:05:00", "2026-11-10T08:00:00", WEEKDAY_CALENDAR],
    ["2026-12-30T20:30:00", "2027-01-04T08:00:00", YEAR_END],
    ["2026-12-31T07:30:00", "2027-01-04T08:00:00", YEAR_END],
  ])("%s 다음은 %s다", (now, opens, calendar) => {
    expect(nextSessionStart(at(now), calendar)).toBe(at(opens));
  });

  it("휴장일에는 장중 시각이어도 거래 중이 아니다", () => {
    expect(isTradingNow(at("2026-12-30T10:00:00"), YEAR_END)).toBe(true);
    expect(isTradingNow(at("2026-12-30T20:00:00"), YEAR_END)).toBe(false);
    expect(isTradingNow(at("2026-12-31T10:00:00"), YEAR_END)).toBe(false);
  });

  it("08:00 전에 받은 자료는 앞 관측일의 것이다", () => {
    expect(lastSessionDayAt(at("2027-01-04T07:59:59"), YEAR_END)).toBe("2026-12-30");
    expect(lastSessionDayAt(at("2027-01-04T08:00:00"), YEAR_END)).toBe("2027-01-04");
  });
});

describe("야간 선물", () => {
  it.each([
    ["월요일", "2026-11-09", WEEKDAY_CALENDAR, true],
    ["금요일", "2026-11-13", WEEKDAY_CALENDAR, false],
    ["일요일", "2026-11-15", WEEKDAY_CALENDAR, false],
    ["휴장일", "2026-11-09", { closedDays: ["20261109"], openOverrides: [] }, false],
    ["휴장 전날", "2026-11-09", { closedDays: ["20261110"], openOverrides: [] }, false],
    ["토요일이 열리는 금요일", "2026-11-13", SATURDAY_OPEN, true],
  ])("%s 야간", (_, date, calendar, expected) => {
    expect(isFuturesNightOpenForStartDate(date, calendar)).toBe(expected);
  });

  it.each([
    ["2026-11-09T17:59:59", false],
    ["2026-11-09T18:00:00", true],
    ["2026-11-10T00:00:00", true],
    ["2026-11-10T06:05:00", true],
    ["2026-11-10T06:05:01", false],
    ["2026-11-13T21:00:00", false],
    ["2026-11-14T02:00:00", false],
  ])("폴링 창 %s", (now, expected) => {
    expect(isFuturesNightPollWindowKst(at(now), WEEKDAY_CALENDAR)).toBe(expected);
  });
});
