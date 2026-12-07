import { describe, expect, it } from "vitest";
import { describeMarketDay, isWeekendKst, marketSession, SESSION_LABEL, sessionLabelOf } from "./marketSession";

const kst = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

describe("marketSession", () => {
  it("평일 KST 구간 경계를 가른다", () => {
    expect(marketSession(kst("2026-11-27T07:59:59"))).toBe("closed");
    expect(marketSession(kst("2026-11-27T08:00:00"))).toBe("preMarket");
    expect(marketSession(kst("2026-11-27T08:49:59"))).toBe("preMarket");
    expect(marketSession(kst("2026-11-27T08:50:00"))).toBe("openingAuction");
    expect(marketSession(kst("2026-11-27T08:59:59"))).toBe("openingAuction");
    expect(marketSession(kst("2026-11-27T09:00:00"))).toBe("regular");
    expect(marketSession(kst("2026-11-27T15:19:59"))).toBe("regular");
    expect(marketSession(kst("2026-11-27T15:20:00"))).toBe("closingAuction");
    expect(marketSession(kst("2026-11-27T15:29:59"))).toBe("closingAuction");
    expect(marketSession(kst("2026-11-27T15:30:00"))).toBe("nxtAfter");
    expect(marketSession(kst("2026-11-27T17:59:59"))).toBe("nxtAfter");
    expect(marketSession(kst("2026-11-27T18:00:00"))).toBe("nxtAfter");
    expect(marketSession(kst("2026-11-27T19:59:59"))).toBe("nxtAfter");
    expect(marketSession(kst("2026-11-27T20:00:00"))).toBe("closed");
  });

  it("주말과 공휴일은 하루 종일 닫힘으로 판정한다", () => {
    expect(marketSession(kst("2026-11-28T10:00:00"))).toBe("closed");
    expect(marketSession(kst("2026-11-29T14:00:00"))).toBe("closed");
    expect(marketSession(kst("2026-11-27T10:00:00"), true)).toBe("closed");
    expect(isWeekendKst(kst("2026-11-27T23:59:59"))).toBe(false);
    expect(isWeekendKst(kst("2026-11-28T00:00:00"))).toBe(true);
    expect(isWeekendKst(kst("2026-11-29T23:59:59"))).toBe(true);
    expect(isWeekendKst(kst("2026-11-30T00:00:00"))).toBe(false);
  });

  it("describeMarketDay와 sessionLabelOf는 주말·공휴일·평일 장외·주말 open override를 정확히 구분한다", () => {
    const sunday = kst("2026-12-06T19:11:00");
    expect(describeMarketDay(sunday, undefined)).toEqual({ closedToday: true, openNow: false, session: "closed", sessionLabel: "휴장" });
    const holiday = kst("2026-11-09T10:00:00");
    expect(describeMarketDay(holiday, true)).toEqual({ closedToday: true, openNow: false, session: "closed", sessionLabel: "휴장" });
    const weekdayAfterClose = kst("2026-11-09T20:10:00");
    expect(describeMarketDay(weekdayAfterClose, false)).toEqual({ closedToday: false, openNow: false, session: "closed", sessionLabel: "장 마감" });
    const weekdayBeforeOpen = kst("2026-11-09T07:30:00");
    expect(describeMarketDay(weekdayBeforeOpen, false)).toEqual({ closedToday: false, openNow: false, session: "closed", sessionLabel: "장 마감" });
    const regular = kst("2026-11-09T10:00:00");
    expect(describeMarketDay(regular, false)).toEqual({ closedToday: false, openNow: true, session: "regular", sessionLabel: "정규장" });
    const satOpen = kst("2026-11-07T10:00:00");
    expect(describeMarketDay(satOpen, false)).toEqual({ closedToday: false, openNow: true, session: "regular", sessionLabel: "정규장" });
    const satOpenAfterClose = kst("2026-11-07T20:05:00");
    expect(describeMarketDay(satOpenAfterClose, false)).toEqual({ closedToday: false, openNow: false, session: "closed", sessionLabel: "장 마감" });
    expect(sessionLabelOf("closed", true)).toBe("휴장");
    expect(sessionLabelOf("closed", false)).toBe("장 마감");
  });
});

describe("SESSION_LABEL", () => {
  it("GLOSSARY의 장 구간 이름을 쓴다", () => {
    expect(SESSION_LABEL.openingAuction).toBe("장전 동시호가");
    expect(SESSION_LABEL.closingAuction).toBe("장후 동시호가");
    expect(Object.values(SESSION_LABEL)).not.toContain("장 마감 동시호가");
  });
});
