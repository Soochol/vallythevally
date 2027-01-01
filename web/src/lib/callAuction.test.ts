import { describe, expect, it } from "vitest";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { callAuctionAt, krxClosedBy } from "./callAuction";
import { DEFAULT_TRADING_HOURS, type TradingHours } from "./marketSession";
import { type TradingCalendar, WEEKDAY_CALENDAR } from "./tradingCalendar";

const kstUnix = (hour: number, minute: number, second = 0): number =>
  Math.floor(Date.UTC(2026, 10, 9, hour - 9, minute, second) / 1000);

const calendarWith = (hours: TradingHours): TradingCalendar => ({ ...WEEKDAY_CALENDAR, tradingHours: { "20261109": hours } });
const auctionAt = (at: UnixSeconds, venue: Venue, nxtEnabled: boolean, closeFilled = false, hours = DEFAULT_TRADING_HOURS) =>
  callAuctionAt(at, { venue, nxtEnabled, krxClosedAt: closeFilled ? kstUnix(0, hours.closeMinute) : null, calendar: calendarWith(hours) });

describe("callAuctionAt", () => {
  it("detects KRX closing auction 15:20~15:30 for krx and combined venues", () => {
    const t = kstUnix(15, 24, 30);
    expect(auctionAt(t, "krx", false)?.kind).toBe("closing");
    expect(auctionAt(t, "krx", false)?.tinyLabel).toBe("장후");
    expect(auctionAt(t, "combined", true)?.kind).toBe("closing");
    expect(auctionAt(t, "nxt", true)).toBeNull();
  });

  it("detects KRX opening auction from 08:30 on krx and from 08:50 on combined", () => {
    const early = kstUnix(8, 35, 0);
    expect(auctionAt(early, "krx", false)?.kind).toBe("opening");
    expect(auctionAt(early, "krx", true)?.kind).toBe("opening");
    expect(auctionAt(early, "combined", true)).toBeNull();
    expect(auctionAt(early, "nxt", true)).toBeNull();

    const t = kstUnix(8, 55, 0);
    expect(auctionAt(t, "krx", false)?.kind).toBe("opening");
    expect(auctionAt(t, "krx", false)?.tinyLabel).toBe("장전");
    expect(auctionAt(t, "combined", false)?.kind).toBe("opening");
    expect(auctionAt(t, "nxt", true)).toBeNull();
  });

  it("detects NXT after auction 15:30~15:40 only when nxtEnabled and venue is nxt or combined", () => {
    const t = kstUnix(15, 35, 0);
    expect(auctionAt(t, "nxt", true)?.kind).toBe("nxt_after");
    expect(auctionAt(t, "nxt", true)?.tinyLabel).toBe("애프터");
    expect(auctionAt(t, "combined", true)?.kind).toBe("nxt_after");
    expect(auctionAt(t, "krx", true)).toBeNull();
    expect(auctionAt(t, "combined", false)).toBeNull();
  });

  it("returns null during regular continuous trading", () => {
    expect(auctionAt(kstUnix(10, 30, 0), "combined", true)).toBeNull();
  });

  it("keeps KRX closing auction active at 15:30:10 before KRX fill and ends at 15:33:00", () => {
    const tail = kstUnix(15, 30, 10);
    expect(auctionAt(tail, "krx", false)?.kind).toBe("closing");
    expect(auctionAt(tail, "combined", false)?.kind).toBe("closing");
    expect(auctionAt(tail, "combined", true)?.kind).toBe("closing");
    expect(auctionAt(tail, "nxt", true)?.kind).toBe("nxt_after");

    expect(auctionAt(tail, "krx", false, true)).toBeNull();
    expect(auctionAt(tail, "combined", false, true)).toBeNull();
    expect(auctionAt(tail, "combined", true, true)?.kind).toBe("nxt_after");
    expect(auctionAt(kstUnix(15, 29, 59), "krx", false, true)?.kind).toBe("closing");

    const cap = kstUnix(15, 33, 0);
    expect(auctionAt(cap, "krx", false)).toBeNull();
    expect(auctionAt(cap, "combined", true)?.kind).toBe("nxt_after");
  });

  it("shifts opening, closing, and nxt_after windows and close fill checks on CSAT day (10:00~16:30)", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    expect(auctionAt(kstUnix(8, 55, 0), "combined", true, false, csat)).toBeNull();
    expect(auctionAt(kstUnix(9, 30, 0), "krx", true, false, csat)?.kind).toBe("opening");
    expect(auctionAt(kstUnix(9, 49, 59), "combined", true, false, csat)).toBeNull();
    expect(auctionAt(kstUnix(9, 50, 0), "combined", true, false, csat)?.kind).toBe("opening");
    expect(auctionAt(kstUnix(10, 0, 0), "combined", true, false, csat)).toBeNull();
    expect(auctionAt(kstUnix(15, 25, 0), "krx", false, false, csat)).toBeNull();
    expect(auctionAt(kstUnix(16, 20, 0), "krx", false, false, csat)?.kind).toBe("closing");
    expect(auctionAt(kstUnix(16, 30, 10), "combined", true, false, csat)?.kind).toBe("closing");
    expect(auctionAt(kstUnix(16, 30, 10), "combined", true, true, csat)?.kind).toBe("nxt_after");
    expect(auctionAt(kstUnix(16, 33, 0), "krx", false, false, csat)).toBeNull();
    expect(auctionAt(kstUnix(16, 39, 59), "nxt", true, false, csat)?.kind).toBe("nxt_after");
    expect(auctionAt(kstUnix(16, 40, 0), "nxt", true, false, csat)).toBeNull();

    expect(krxClosedBy(kstUnix(15, 30, 10), kstUnix(15, 30, 10), calendarWith(csat))).toBe(false);
    expect(krxClosedBy(kstUnix(16, 30, 10), kstUnix(16, 29, 59), calendarWith(csat))).toBe(false);
    expect(krxClosedBy(kstUnix(16, 30, 10), kstUnix(16, 30, 0), calendarWith(csat))).toBe(true);
  });
});
