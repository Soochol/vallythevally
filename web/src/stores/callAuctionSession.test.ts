import { describe, expect, it } from "vitest";
import { activeCallAuction } from "./callAuctionSession";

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
});
