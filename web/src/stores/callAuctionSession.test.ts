import { describe, expect, it } from "vitest";
import { activeCallAuction } from "./callAuctionSession";
import { isKrxCloseFilledOnDay } from "./expectedHistory";

const kstUnix = (hour: number, minute: number, second = 0): number =>
  Math.floor(Date.UTC(2026, 10, 9, hour - 9, minute, second) / 1000);

describe("activeCallAuction", () => {
  it("detects KRX closing auction 15:20~15:30 for krx and combined venues", () => {
    const t = kstUnix(15, 24, 30);
    expect(activeCallAuction(t, "krx", false)?.kind).toBe("closing");
    expect(activeCallAuction(t, "krx", false)?.tinyLabel).toBe("장후");
    expect(activeCallAuction(t, "combined", true)?.kind).toBe("closing");
    expect(activeCallAuction(t, "nxt", true)).toBeNull();
  });

  it("detects KRX opening auction from 08:30 on krx and from 08:50 on combined", () => {
    const early = kstUnix(8, 35, 0);
    expect(activeCallAuction(early, "krx", false)?.kind).toBe("opening");
    expect(activeCallAuction(early, "krx", true)?.kind).toBe("opening");
    expect(activeCallAuction(early, "combined", true)).toBeNull();
    expect(activeCallAuction(early, "nxt", true)).toBeNull();

    const t = kstUnix(8, 55, 0);
    expect(activeCallAuction(t, "krx", false)?.kind).toBe("opening");
    expect(activeCallAuction(t, "krx", false)?.tinyLabel).toBe("장전");
    expect(activeCallAuction(t, "combined", false)?.kind).toBe("opening");
    expect(activeCallAuction(t, "nxt", true)).toBeNull();
  });

  it("detects NXT after auction 15:30~15:40 only when nxtEnabled and venue is nxt or combined", () => {
    const t = kstUnix(15, 35, 0);
    expect(activeCallAuction(t, "nxt", true)?.kind).toBe("nxt_after");
    expect(activeCallAuction(t, "nxt", true)?.tinyLabel).toBe("애프터");
    expect(activeCallAuction(t, "combined", true)?.kind).toBe("nxt_after");
    expect(activeCallAuction(t, "krx", true)).toBeNull();
    expect(activeCallAuction(t, "combined", false)).toBeNull();
  });

  it("returns null during regular continuous trading", () => {
    expect(activeCallAuction(kstUnix(10, 30, 0), "combined", true)).toBeNull();
  });

  it("keeps KRX closing auction active at 15:30:10 before KRX fill and ends at 15:33:00", () => {
    const tail = kstUnix(15, 30, 10);
    expect(activeCallAuction(tail, "krx", false)?.kind).toBe("closing");
    expect(activeCallAuction(tail, "combined", false)?.kind).toBe("closing");
    expect(activeCallAuction(tail, "combined", true)?.kind).toBe("closing");
    expect(activeCallAuction(tail, "nxt", true)?.kind).toBe("nxt_after");

    expect(activeCallAuction(tail, "krx", false, true)).toBeNull();
    expect(activeCallAuction(tail, "combined", false, true)).toBeNull();
    expect(activeCallAuction(tail, "combined", true, true)?.kind).toBe("nxt_after");
    expect(activeCallAuction(kstUnix(15, 29, 59), "krx", false, true)?.kind).toBe("closing");

    const cap = kstUnix(15, 33, 0);
    expect(activeCallAuction(cap, "krx", false)).toBeNull();
    expect(activeCallAuction(cap, "combined", true)?.kind).toBe("nxt_after");
  });

  it("shifts opening, closing, and nxt_after windows and close fill checks on CSAT day (10:00~16:30)", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    expect(activeCallAuction(kstUnix(8, 55, 0), "combined", true, false, csat)).toBeNull();
    expect(activeCallAuction(kstUnix(9, 30, 0), "krx", true, false, csat)?.kind).toBe("opening");
    expect(activeCallAuction(kstUnix(9, 49, 59), "combined", true, false, csat)).toBeNull();
    expect(activeCallAuction(kstUnix(9, 50, 0), "combined", true, false, csat)?.kind).toBe("opening");
    expect(activeCallAuction(kstUnix(10, 0, 0), "combined", true, false, csat)).toBeNull();
    expect(activeCallAuction(kstUnix(15, 25, 0), "krx", false, false, csat)).toBeNull();
    expect(activeCallAuction(kstUnix(16, 20, 0), "krx", false, false, csat)?.kind).toBe("closing");
    expect(activeCallAuction(kstUnix(16, 30, 10), "combined", true, false, csat)?.kind).toBe("closing");
    expect(activeCallAuction(kstUnix(16, 30, 10), "combined", true, true, csat)?.kind).toBe("nxt_after");
    expect(activeCallAuction(kstUnix(16, 33, 0), "krx", false, false, csat)).toBeNull();
    expect(activeCallAuction(kstUnix(16, 39, 59), "nxt", true, false, csat)?.kind).toBe("nxt_after");
    expect(activeCallAuction(kstUnix(16, 40, 0), "nxt", true, false, csat)).toBeNull();

    expect(isKrxCloseFilledOnDay(kstUnix(15, 30, 10), kstUnix(15, 30, 10), csat)).toBe(false);
    expect(isKrxCloseFilledOnDay(kstUnix(16, 29, 59), kstUnix(16, 30, 10), csat)).toBe(false);
    expect(isKrxCloseFilledOnDay(kstUnix(16, 30, 0), kstUnix(16, 30, 10), csat)).toBe(true);
  });
});
