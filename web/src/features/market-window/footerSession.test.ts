import { describe, expect, it, test } from "vitest";
import type { Venue } from "../../api/generated/Venue";
import { DEFAULT_TRADING_HOURS, type FeedScheduleSymbol } from "../../lib/marketSession";
import { footerSessionOf, type FooterSession } from "./footerSession";

const at = (clock: string, date = "2026-11-18") => Date.parse(`${date}T${clock}+09:00`) / 1000;
const BOTH: FeedScheduleSymbol = { kind: "common", nxtEnabled: true };
const KRX_ONLY: FeedScheduleSymbol = { kind: "common", nxtEnabled: false };
const KRX_ETF: FeedScheduleSymbol = { kind: "etf", nxtEnabled: false };
const base = { hours: DEFAULT_TRADING_HOURS, closedToday: false } as const;

const DAY: readonly (readonly [string, FooterSession, FooterSession, FooterSession])[] = [
  ["07:59:59", "beforeOpen", "beforeOpen", "beforeOpen"],
  ["08:00:00", "preMarket", "beforeOpen", "preMarket"],
  ["08:30:00", "preMarket", "openingAuction", "preMarket"],
  ["08:49:59", "preMarket", "openingAuction", "preMarket"],
  ["08:50:00", "openingAuction", "openingAuction", "nxtPause"],
  ["09:00:00", "regular", "regular", "regular"],
  ["15:19:59", "regular", "regular", "regular"],
  ["15:20:00", "closingAuction", "closingAuction", "nxtPause"],
  ["15:30:00", "afterAuction", "regular", "afterAuction"],
  ["15:40:00", "afterMarket", "regular", "afterMarket"],
  ["16:00:00", "afterMarket", "afterMarket", "afterMarket"],
  ["19:59:59", "afterMarket", "afterMarket", "afterMarket"],
  ["20:00:00", "closed", "closed", "closed"],
];

test.each(DAY)("%s의 장 이름은 통합 %s, KRX %s, NXT %s다", (clock, combined, krx, nxt) => {
  const shown = (venue: Venue, symbol: FeedScheduleSymbol) => footerSessionOf({ ...base, now: at(clock), venue, symbol });
  expect(shown("combined", BOTH)).toBe(combined);
  expect(shown("krx", BOTH)).toBe(krx);
  expect(shown("combined", KRX_ONLY)).toBe(krx);
  expect(shown("nxt", BOTH)).toBe(nxt);
});

describe("footerSessionOf", () => {
  it("NXT에서 거래되지 않는 ETF는 애프터마켓 없이 16:00에 장이 끝난다", () => {
    expect(footerSessionOf({ ...base, now: at("15:59:59"), venue: "combined", symbol: KRX_ETF })).toBe("regular");
    expect(footerSessionOf({ ...base, now: at("16:00:00"), venue: "combined", symbol: KRX_ETF })).toBe("closed");
  });

  it("쉬는 날은 시각과 관계없이 휴장이고 서버 답이 없으면 주말만 쉬는 날로 본다", () => {
    expect(footerSessionOf({ ...base, closedToday: true, now: at("10:00:00"), venue: "combined", symbol: BOTH })).toBe("holiday");
    expect(footerSessionOf({ ...base, closedToday: undefined, now: at("10:00:00", "2026-11-21"), venue: "combined", symbol: BOTH })).toBe("holiday");
    expect(footerSessionOf({ ...base, closedToday: undefined, now: at("10:00:00"), venue: "combined", symbol: BOTH })).toBe("regular");
  });

  it("개장이 늦은 날은 정규장과 동시호가가 함께 밀린다", () => {
    const hours = { openMinute: 600, closeMinute: 990 };
    expect(footerSessionOf({ ...base, hours, now: at("09:30:00"), venue: "krx", symbol: BOTH })).toBe("openingAuction");
    expect(footerSessionOf({ ...base, hours, now: at("16:15:00"), venue: "krx", symbol: BOTH })).toBe("regular");
    expect(footerSessionOf({ ...base, hours, now: at("16:20:00"), venue: "krx", symbol: BOTH })).toBe("closingAuction");
  });
});
