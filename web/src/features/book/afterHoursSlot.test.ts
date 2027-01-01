import { describe, expect, it } from "vitest";
import { kstDay } from "../../lib/kst";
import { calendarWithToday, type TradingCalendar } from "../../lib/tradingCalendar";
import { type AfterHoursSlot, afterHoursValue, slotDate, shownAfterHours } from "./afterHoursSlot";
import type { AfterHoursState } from "./bookModel";

const at = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const day = (date: string): number => kstDay(at(date, "00:00:00"));
const slot = (session: "pre" | "post", date: string): AfterHoursSlot => ({ session, day: day(date) });
const OPEN: TradingCalendar = { closedDays: [], openOverrides: [] };

describe("shownAfterHours", () => {
  it("거래일 08:30부터 장전, 15:30부터 장후를 보이고 진행 중은 구간 안이다", () => {
    expect(shownAfterHours(at("2026-11-18", "08:29:59"), OPEN)).toEqual({ slot: slot("post", "2026-11-17"), live: false });
    expect(shownAfterHours(at("2026-11-18", "08:30:00"), OPEN)).toEqual({ slot: slot("pre", "2026-11-18"), live: true });
    expect(shownAfterHours(at("2026-11-18", "08:40:59"), OPEN).live).toBe(true);
    expect(shownAfterHours(at("2026-11-18", "08:41:00"), OPEN)).toEqual({ slot: slot("pre", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-18", "10:00:00"), OPEN)).toEqual({ slot: slot("pre", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-18", "15:29:59"), OPEN)).toEqual({ slot: slot("pre", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-18", "15:30:00"), OPEN)).toEqual({ slot: slot("post", "2026-11-18"), live: true });
    expect(shownAfterHours(at("2026-11-18", "16:00:59"), OPEN).live).toBe(true);
    expect(shownAfterHours(at("2026-11-18", "17:00:00"), OPEN)).toEqual({ slot: slot("post", "2026-11-18"), live: false });
  });

  it("주말은 직전 거래일의 장후이고 월요일 08:10도 금요일의 장후다", () => {
    expect(shownAfterHours(at("2026-11-21", "10:00:00"), OPEN)).toEqual({ slot: slot("post", "2026-11-20"), live: false });
    expect(shownAfterHours(at("2026-11-22", "16:00:00"), OPEN)).toEqual({ slot: slot("post", "2026-11-20"), live: false });
    expect(shownAfterHours(at("2026-11-23", "08:10:00"), OPEN)).toEqual({ slot: slot("post", "2026-11-20"), live: false });
  });

  it("공휴일과 그 다음 날 아침은 휴장일을 건너뛴 직전 거래일의 장후다", () => {
    const holiday: TradingCalendar = { closedDays: ["20261119"], openOverrides: [] };
    expect(shownAfterHours(at("2026-11-19", "08:35:00"), holiday)).toEqual({ slot: slot("post", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-20", "08:10:00"), holiday)).toEqual({ slot: slot("post", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-20", "08:35:00"), holiday)).toEqual({ slot: slot("pre", "2026-11-20"), live: true });
  });

  it("서버가 알린 오늘 휴장이 달력보다 앞서고 휴일 개장일은 주말이어도 거래일이다", () => {
    expect(shownAfterHours(at("2026-11-18", "08:35:00"), calendarWithToday(OPEN, at("2026-11-18", "08:35:00"), true))).toEqual({ slot: slot("post", "2026-11-17"), live: false });
    expect(shownAfterHours(at("2026-11-21", "08:35:00"), { ...OPEN, openOverrides: ["20261121"] })).toEqual({ slot: slot("pre", "2026-11-21"), live: true });
  });

  it("개장 지연일(수능)은 09:30~09:41 장전, 16:30~17:01 장후를 보이고 그 전에는 직전 거래일 장후를 유지한다", () => {
    const csat: TradingCalendar = {
      ...OPEN,
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    };
    expect(shownAfterHours(at("2026-11-19", "08:35:00"), csat)).toEqual({ slot: slot("post", "2026-11-18"), live: false });
    expect(shownAfterHours(at("2026-11-19", "09:30:00"), csat)).toEqual({ slot: slot("pre", "2026-11-19"), live: true });
    expect(shownAfterHours(at("2026-11-19", "09:40:59"), csat)).toEqual({ slot: slot("pre", "2026-11-19"), live: true });
    expect(shownAfterHours(at("2026-11-19", "09:41:00"), csat)).toEqual({ slot: slot("pre", "2026-11-19"), live: false });
    expect(shownAfterHours(at("2026-11-19", "15:45:00"), csat)).toEqual({ slot: slot("pre", "2026-11-19"), live: false });
    expect(shownAfterHours(at("2026-11-19", "16:30:00"), csat)).toEqual({ slot: slot("post", "2026-11-19"), live: true });
    expect(shownAfterHours(at("2026-11-19", "17:00:59"), csat)).toEqual({ slot: slot("post", "2026-11-19"), live: true });
    expect(shownAfterHours(at("2026-11-19", "17:01:00"), csat)).toEqual({ slot: slot("post", "2026-11-19"), live: false });
    expect(shownAfterHours(at("2026-11-20", "08:10:00"), csat)).toEqual({ slot: slot("post", "2026-11-19"), live: false });
  });
});

describe("slotDate", () => {
  it("요청에 쓰는 YYYYMMDD다", () => {
    expect(slotDate(slot("post", "2026-11-18"))).toBe("20261118");
  });
});

describe("afterHoursValue", () => {
  const live = (t: number, askQty: number, bidQty: number): AfterHoursState => ({ source: "live", totals: { t, askQty, bidQty } });
  const snapshot = (t: number, askQty: number, bidQty: number): AfterHoursState => ({ source: "snapshot", totals: { t, askQty, bidQty } });
  const pre = { slot: slot("pre", "2026-11-18"), live: false };
  const preLive = { ...pre, live: true };
  const none = { feed: null, stored: null, served: null };

  it("후보가 없으면 값이 없다", () => {
    expect(afterHoursValue(pre, none)).toBeNull();
  });

  it("보여 줄 구간에 속한 후보 가운데 t가 가장 늦은 것을 고른다", () => {
    const feed = live(at("2026-11-18", "08:36:00"), 10, 20);
    const stored = { t: at("2026-11-18", "08:38:00"), askQty: 30, bidQty: 40 };
    const served = { t: at("2026-11-18", "08:40:50"), askQty: 50, bidQty: 60 };
    expect(afterHoursValue(pre, { feed, stored, served })).toEqual(served);
    expect(afterHoursValue(pre, { feed, stored, served: null })).toEqual(stored);
    expect(afterHoursValue(pre, { feed, stored: null, served: null })).toEqual(feed.totals);
  });

  it("0 대 0도 값이다", () => {
    const feed = live(at("2026-11-18", "08:36:00"), 0, 0);
    expect(afterHoursValue(pre, { ...none, feed })).toEqual({ t: feed.totals.t, askQty: 0, bidQty: 0 });
  });

  it("다른 구간이나 다른 날의 값은 후보가 아니다", () => {
    const yesterdayPre = { t: at("2026-11-17", "08:36:00"), askQty: 1, bidQty: 2 };
    const todayPost = { t: at("2026-11-18", "15:45:00"), askQty: 3, bidQty: 4 };
    expect(afterHoursValue(pre, { feed: live(todayPost.t, 3, 4), stored: yesterdayPre, served: todayPost })).toBeNull();
    expect(afterHoursValue({ slot: slot("post", "2026-11-18"), live: false }, { ...none, served: todayPost })).toEqual(todayPost);
  });

  it("구간 밖 시각의 값은 후보가 아니다", () => {
    expect(afterHoursValue(pre, { ...none, stored: { t: at("2026-11-18", "10:00:00"), askQty: 1, bidQty: 2 } })).toBeNull();
  });

  it("휴일 개장일이 주말이어도 그날 구간 안의 값은 후보다", () => {
    const saturdayPre = { slot: slot("pre", "2026-11-21"), live: true };
    const totals = { t: at("2026-11-21", "08:36:00"), askQty: 4, bidQty: 5 };
    expect(afterHoursValue(saturdayPre, { feed: live(totals.t, 4, 5), stored: null, served: null })).toEqual(totals);
    expect(afterHoursValue(saturdayPre, { ...none, stored: totals })).toEqual(totals);
    expect(afterHoursValue(saturdayPre, { ...none, served: totals })).toEqual(totals);
  });

  it("조회 스냅샷 값은 진행 중인 구간에서 다른 후보가 없을 때만 쓴다", () => {
    const state = snapshot(at("2026-11-18", "08:35:00"), 5_000, 0);
    expect(afterHoursValue(preLive, { ...none, feed: state })).toEqual(state.totals);
    expect(afterHoursValue(pre, { ...none, feed: state })).toBeNull();
    const served = { t: at("2026-11-18", "08:30:30"), askQty: 1, bidQty: 1 };
    expect(afterHoursValue(preLive, { feed: state, stored: null, served })).toEqual(served);
  });

  it("개장 지연일(수능) 다음 날 아침에도 전일 16:59 장후 잔량을 그 슬롯 값으로 인정한다", () => {
    const csatHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const csatPost = { slot: slot("post", "2026-11-19"), live: false };
    const totals = { t: at("2026-11-19", "16:59:58"), askQty: 4_200, bidQty: 100 };
    expect(afterHoursValue(csatPost, { ...none, served: totals }, csatHours)).toEqual(totals);
    expect(afterHoursValue(csatPost, { ...none, stored: totals }, csatHours)).toEqual(totals);
    expect(afterHoursValue(csatPost, { ...none, served: totals })).toBeNull();
  });
});
