import { expect, test } from "vitest";
import { kstDay } from "../../lib/kst";
import { calendarWithToday, type TradingCalendar, WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { closingBookNote, type ClosingCut, closingCutOf, closingDayOf, closingSessionOf } from "./closingSession";

const at = (stamp: string): number => Date.parse(`${stamp}+09:00`) / 1000;
const dayOf = (date: string): number => kstDay(at(`${date}T12:00:00`));
const noteOf = (depth: string | undefined, now: string, cut: ClosingCut, calendar: TradingCalendar = WEEKDAY_CALENDAR) =>
  closingBookNote(depth === undefined ? undefined : at(depth), at(now), closingSessionOf(at(now), calendar, "combined", cut === "nxt"));

test.each([
  ["2026-11-18T05:59:59", "2026-11-17"],
  ["2026-11-18T06:00:00", "2026-11-18"],
  ["2026-11-18T23:59:59", "2026-11-18"],
  ["2026-11-19T00:00:00", "2026-11-18"],
  ["2026-11-21T10:00:00", "2026-11-20"],
  ["2026-11-22T21:00:00", "2026-11-20"],
  ["2026-11-23T05:59:59", "2026-11-20"],
  ["2026-11-23T06:00:00", "2026-11-23"],
])("%s에는 %s의 호가를 보인다", (now, day) => {
  expect(closingDayOf(at(now), WEEKDAY_CALENDAR)).toBe(dayOf(day));
});

test("평일 휴장일에는 06:00이 지나도 앞 거래일의 호가를 유지한다", () => {
  const thursday = dayOf("2026-11-19");
  expect(closingDayOf(at("2026-11-20T10:00:00"), calendarWithToday(WEEKDAY_CALENDAR, at("2026-11-20T10:00:00"), true))).toBe(thursday);
  const closedFriday: TradingCalendar = { ...WEEKDAY_CALENDAR, closedDays: ["20261120"] };
  expect(closingDayOf(at("2026-11-23T05:59:59"), closedFriday)).toBe(thursday);
  expect(closingDayOf(at("2026-11-23T06:00:00"), closedFriday)).toBe(dayOf("2026-11-23"));
});

test("마감 시각은 NXT 거래 종목의 통합·NXT 호가가 20:00이고 나머지는 정규장 마감이다", () => {
  expect([closingCutOf("combined", true), closingCutOf("nxt", true), closingCutOf("krx", true), closingCutOf("combined", false)]).toEqual(["nxt", "nxt", "regular", "regular"]);
});

test("마감 호가 안내는 마감 뒤 그 마감 분까지의 호가일 때 나온다", () => {
  expect(noteOf("2026-11-18T15:29:58", "2026-11-18T15:29:59", "regular")).toBeNull();
  expect(noteOf("2026-11-18T15:29:58", "2026-11-18T15:30:00", "regular")).toBe("15:30 마감 호가");
  expect(noteOf("2026-11-18T15:30:00", "2026-11-18T18:00:00", "regular")).toBe("15:30 마감 호가");
  expect(noteOf("2026-11-18T16:00:01", "2026-11-18T16:00:02", "regular")).toBeNull();
  expect(noteOf("2026-11-18T19:59:58", "2026-11-18T19:59:59", "nxt")).toBeNull();
  expect(noteOf("2026-11-18T19:59:58", "2026-11-18T20:00:00", "nxt")).toBe("20:00 마감 호가");
  expect(noteOf(undefined, "2026-11-18T20:00:00", "nxt")).toBeNull();
});

test("날짜가 바뀌면 안내에 호가의 날짜를 붙이고 다음 거래일 06:00에 지운다", () => {
  expect(noteOf("2026-11-20T19:59:58", "2026-11-21T00:00:00", "nxt")).toBe("11/20 20:00 마감 호가");
  expect(noteOf("2026-11-20T15:29:58", "2026-11-23T05:59:59", "regular")).toBe("11/20 15:30 마감 호가");
  expect(noteOf("2026-11-20T17:50:10", "2026-11-21T10:00:00", "regular")).toBe("11/20 17:50 호가");
  expect(noteOf("2026-11-20T19:59:58", "2026-11-23T06:00:00", "nxt")).toBeNull();
});

test("개장 지연일은 정규장 마감 시각을 따르고 NXT 마감은 20:00 그대로다", () => {
  const csat: TradingCalendar = { ...WEEKDAY_CALENDAR, tradingHours: { "20261118": { openMinute: 600, closeMinute: 990 } } };
  expect(noteOf("2026-11-18T15:29:58", "2026-11-18T15:30:00", "regular", csat)).toBeNull();
  expect(noteOf("2026-11-18T16:29:58", "2026-11-18T16:30:00", "regular", csat)).toBe("16:30 마감 호가");
  expect(noteOf("2026-11-18T16:31:00", "2026-11-18T18:00:00", "regular", csat)).toBeNull();
  expect(noteOf("2026-11-18T19:59:58", "2026-11-19T01:00:00", "nxt", csat)).toBe("11/18 20:00 마감 호가");
});
