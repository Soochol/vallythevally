import { describe, expect, it } from "vitest";
import {
  describeMarketDay,
  isAfterMarketUnsupported,
  isFuturesNightOpenForStartDate,
  isFuturesNightPollWindowKst,
  isKstIsoDateTradingDay,
  isPollWindowKst,
  isSymbolRegularClosed,
  isWeekendKst,
  marketSession,
  pollIntervalMs,
  POLL_GRACE_SECONDS,
  SESSION_LABEL,
  sessionLabelOf,
  type NightCalendar,
} from "./marketSession";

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

  it("개장 지연일(수능 10:00~16:30, 신년 10:00~15:30)은 이동한 세션 경계를 따른다", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    expect(marketSession(kst("2026-11-19T09:49:59"), false, csat)).toBe("preMarket");
    expect(marketSession(kst("2026-11-19T09:50:00"), false, csat)).toBe("openingAuction");
    expect(marketSession(kst("2026-11-19T09:59:59"), false, csat)).toBe("openingAuction");
    expect(marketSession(kst("2026-11-19T10:00:00"), false, csat)).toBe("regular");
    expect(marketSession(kst("2026-11-19T15:30:00"), false, csat)).toBe("regular");
    expect(marketSession(kst("2026-11-19T16:19:59"), false, csat)).toBe("regular");
    expect(marketSession(kst("2026-11-19T16:20:00"), false, csat)).toBe("closingAuction");
    expect(marketSession(kst("2026-11-19T16:29:59"), false, csat)).toBe("closingAuction");
    expect(marketSession(kst("2026-11-19T16:30:00"), false, csat)).toBe("nxtAfter");
    expect(describeMarketDay(kst("2026-11-19T15:45:00"), false, csat)).toEqual({
      closedToday: false,
      openNow: true,
      session: "regular",
      sessionLabel: "정규장",
    });

    const newYear = { openMinute: 600, closeMinute: 930 };
    expect(marketSession(kst("2026-01-02T09:50:00"), false, newYear)).toBe("openingAuction");
    expect(marketSession(kst("2026-01-02T10:00:00"), false, newYear)).toBe("regular");
    expect(marketSession(kst("2026-01-02T15:20:00"), false, newYear)).toBe("closingAuction");
    expect(marketSession(kst("2026-01-02T15:30:00"), false, newYear)).toBe("nxtAfter");
  });
});

describe("SESSION_LABEL", () => {
  it("GLOSSARY의 장 구간 이름을 쓴다", () => {
    expect(SESSION_LABEL.openingAuction).toBe("장전 동시호가");
    expect(SESSION_LABEL.closingAuction).toBe("장후 동시호가");
    expect(Object.values(SESSION_LABEL)).not.toContain("장 마감 동시호가");
  });
});

describe("pollIntervalMs", () => {
  const REFRESH = 60_000;
  const HOUR_MS = 3_600_000;

  it("마감 후 여유는 20시부터 1시간이고, 21:00:00부터 장외다", () => {
    expect(POLL_GRACE_SECONDS).toBe(3600);
    expect(isPollWindowKst(kst("2026-11-27T07:59:59"))).toBe(false);
    expect(isPollWindowKst(kst("2026-11-27T08:00:00"))).toBe(true);
    expect(isPollWindowKst(kst("2026-11-27T19:59:59"))).toBe(true);
    expect(isPollWindowKst(kst("2026-11-27T20:00:00"))).toBe(true);
    expect(isPollWindowKst(kst("2026-11-27T20:59:59"))).toBe(true);
    expect(isPollWindowKst(kst("2026-11-27T21:00:00"))).toBe(false);
  });

  it("창 안에서는 원래 주기를 그대로 준다", () => {
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T10:00:00"), false)).toBe(REFRESH);
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T20:30:00"), undefined)).toBe(REFRESH);
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T20:59:59"), false)).toBe(REFRESH);
  });

  it("장외에는 다음 08:00까지의 시간을 준다", () => {
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T21:00:00"), false)).toBe(11 * HOUR_MS);
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T23:59:59"), false)).toBe(8 * HOUR_MS + 1_000);
    expect(pollIntervalMs(REFRESH, kst("2026-11-28T00:00:00"), false)).toBe(8 * HOUR_MS);
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T07:59:59"), false)).toBe(1_000);
  });

  it("서버가 오늘 휴장이라고 하면 낮에도 다음 08:00까지 쉰다", () => {
    expect(pollIntervalMs(REFRESH, kst("2026-11-27T10:00:00"), true)).toBe(22 * HOUR_MS);
  });

  it("서버가 알려 주지 않으면 주말 낮에도 원래 주기를 유지한다", () => {
    expect(pollIntervalMs(REFRESH, kst("2026-11-28T10:00:00"), undefined)).toBe(REFRESH);
    expect(pollIntervalMs(REFRESH, kst("2026-11-28T10:00:00"), false)).toBe(REFRESH);
  });
});

describe("isAfterMarketUnsupported and isSymbolRegularClosed", () => {
  const etf = { kind: "etf", nxtEnabled: false } as const;
  const etfNxt = { kind: "etf", nxtEnabled: true } as const;
  const etn = { kind: "etn", nxtEnabled: false } as const;
  const etnNxt = { kind: "etn", nxtEnabled: true } as const;
  const common = { kind: "common", nxtEnabled: false } as const;
  const commonNxt = { kind: "common", nxtEnabled: true } as const;
  const preferred = { kind: "preferred", nxtEnabled: false } as const;

  it("NXT 미지원 ETF와 ETN만 애프터마켓 미지원 종목으로 판정한다", () => {
    expect(isAfterMarketUnsupported(etf)).toBe(true);
    expect(isAfterMarketUnsupported(etn)).toBe(true);
    expect(isAfterMarketUnsupported(etfNxt)).toBe(false);
    expect(isAfterMarketUnsupported(etnNxt)).toBe(false);
    expect(isAfterMarketUnsupported(common)).toBe(false);
    expect(isAfterMarketUnsupported(commonNxt)).toBe(false);
    expect(isAfterMarketUnsupported(preferred)).toBe(false);
    expect(isAfterMarketUnsupported(null)).toBe(false);
    expect(isAfterMarketUnsupported(undefined)).toBe(false);
  });

  it("ETF·ETN(NXT 미지원)은 장중에는 열림이고 15:30 이후·장전·주말·휴장일에는 닫힘으로 판정한다", () => {
    for (const symbol of [etf, etn]) {
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T08:00:00"), false)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T10:00:00"), false)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T15:29:59"), false)).toBe(false);

      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T15:30:00"), false)).toBe(true);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T16:30:00"), false)).toBe(true);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T20:30:00"), false)).toBe(true);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T07:59:59"), false)).toBe(true);

      expect(isSymbolRegularClosed(symbol, kst("2026-11-28T10:00:00"))).toBe(true);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T10:00:00"), true)).toBe(true);
    }
  });

  it("일반 주식·우선주·NXT 지원 ETF/ETN은 장 마감 뒤에도 false를 반환한다", () => {
    const afterClose = kst("2026-11-27T16:30:00");
    const night = kst("2026-11-27T20:30:00");
    for (const symbol of [common, commonNxt, preferred, etfNxt, etnNxt, null, undefined]) {
      expect(isSymbolRegularClosed(symbol, afterClose, false)).toBe(false);
      expect(isSymbolRegularClosed(symbol, night, false)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-28T10:00:00"))).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-27T10:00:00"), true)).toBe(false);
    }
  });

  it("개장 지연일에는 NXT 미지원 ETF·ETN도 지연된 마감 시각 전까지 열림을 유지한다", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    const newYear = { openMinute: 600, closeMinute: 930 };
    for (const symbol of [etf, etn]) {
      expect(isSymbolRegularClosed(symbol, kst("2026-11-19T15:30:00"), false, csat)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-19T16:29:59"), false, csat)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-11-19T16:30:00"), false, csat)).toBe(true);
      expect(isSymbolRegularClosed(symbol, kst("2026-01-02T15:29:59"), false, newYear)).toBe(false);
      expect(isSymbolRegularClosed(symbol, kst("2026-01-02T15:30:00"), false, newYear)).toBe(true);
    }
  });
});

describe("야간 선물 거래일·폴링 창 판정", () => {
  const emptyCalendar: NightCalendar = { closedDays: [], openOverrides: [], marketClosedToday: null };

  it("월~목 야간은 열리고 금·토·일 야간과 휴장일·휴장 전날 야간은 닫힌다", () => {
    expect(isFuturesNightOpenForStartDate("2026-11-09", kst("2026-11-09T18:00:00"), emptyCalendar)).toBe(true);
    expect(isFuturesNightOpenForStartDate("2026-11-12", kst("2026-11-12T18:00:00"), emptyCalendar)).toBe(true);
    expect(isFuturesNightOpenForStartDate("2026-11-13", kst("2026-11-13T18:00:00"), emptyCalendar)).toBe(false);
    expect(isFuturesNightOpenForStartDate("2026-11-14", kst("2026-11-14T18:00:00"), emptyCalendar)).toBe(false);
    expect(isFuturesNightOpenForStartDate("2026-11-15", kst("2026-11-15T18:00:00"), emptyCalendar)).toBe(false);

    const holidayToday: NightCalendar = { closedDays: ["20261109"], openOverrides: [], marketClosedToday: true };
    expect(isFuturesNightOpenForStartDate("2026-11-09", kst("2026-11-09T18:00:00"), holidayToday)).toBe(false);

    const holidayTomorrow: NightCalendar = { closedDays: ["20261110"], openOverrides: [], marketClosedToday: false };
    expect(isFuturesNightOpenForStartDate("2026-11-09", kst("2026-11-09T18:00:00"), holidayTomorrow)).toBe(false);

    const closedTodayOnly: NightCalendar = { closedDays: [], openOverrides: [], marketClosedToday: true };
    expect(isKstIsoDateTradingDay("2026-11-09", kst("2026-11-09T18:00:00"), closedTodayOnly)).toBe(false);
    expect(isFuturesNightOpenForStartDate("2026-11-09", kst("2026-11-09T18:00:00"), closedTodayOnly)).toBe(false);

    const overrideOpen: NightCalendar = { closedDays: ["20261114"], openOverrides: ["20261114"], marketClosedToday: null };
    expect(isKstIsoDateTradingDay("2026-11-14", kst("2026-11-13T18:00:00"), overrideOpen)).toBe(true);
    expect(isFuturesNightOpenForStartDate("2026-11-13", kst("2026-11-13T18:00:00"), overrideOpen)).toBe(true);
  });

  it("야간 폴링 창은 열리는 날의 18:00~익일 06:05까지만 참이다", () => {
    expect(isFuturesNightPollWindowKst(kst("2026-11-09T17:59:59"), emptyCalendar)).toBe(false);
    expect(isFuturesNightPollWindowKst(kst("2026-11-09T18:00:00"), emptyCalendar)).toBe(true);
    expect(isFuturesNightPollWindowKst(kst("2026-11-09T23:59:59"), emptyCalendar)).toBe(true);
    expect(isFuturesNightPollWindowKst(kst("2026-11-10T00:00:00"), emptyCalendar)).toBe(true);
    expect(isFuturesNightPollWindowKst(kst("2026-11-10T06:05:00"), emptyCalendar)).toBe(true);
    expect(isFuturesNightPollWindowKst(kst("2026-11-10T06:05:01"), emptyCalendar)).toBe(false);

    expect(isFuturesNightPollWindowKst(kst("2026-11-13T21:00:00"), emptyCalendar)).toBe(false);
    expect(isFuturesNightPollWindowKst(kst("2026-11-14T02:00:00"), emptyCalendar)).toBe(false);
  });
});
