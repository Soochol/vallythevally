import { describe, expect, it } from "vitest";
import type { BookState, BookView } from "../book/bookModel";
import type { ReplayView } from "../book-replay/replay";
import { ladderInput } from "../../test/ladderInput";
import { viForExpected } from "../../lib/callAuction";
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { resolveLadderMarket } from "./ladderMarket";

const LIVE_VIEW: BookView = {
  asks: [{ price: 70_100, quantity: 100, change: 0 }],
  bids: [{ price: 70_000, quantity: 200, change: 0 }],
  totalAsk: 1_000,
  totalBid: 2_000,
  expected: { price: 70_050, qty: 50 },
  t: 1_764_030_000,
};

const PAST_VIEW: BookView = {
  asks: [{ price: 69_100, quantity: 30, change: 0 }],
  bids: [{ price: 69_000, quantity: 40, change: 0 }],
  totalAsk: 300,
  totalBid: 400,
  expected: null,
  t: 1_763_943_600,
};

const LIVE_BOOK: BookState = { phase: "live", view: LIVE_VIEW };

describe("resolveLadderMarket", () => {
  it("resolves live book, regular totals, and header prices when replay is live", () => {
    const resolved = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));

    expect(resolved.replayLocked).toBe(false);
    expect(resolved.view).toBe(LIVE_VIEW);
    expect(resolved.headPrice).toBe(70_000);
    expect(resolved.headPreviousClose).toBe(69_500);
    expect(resolved.totals).toEqual({ ask: 1_000, bid: 2_000, source: "regular", description: null });
    expect(resolved.pastRows).toHaveLength(0);
  });

  it("locks orders immediately when replayEnabled is true even while replay view is still live", () => {
    const resolved = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      replayEnabled: true,
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));

    expect(resolved.replayLocked).toBe(true);
    expect(resolved.view).toBe(LIVE_VIEW);
    expect(resolved.headPrice).toBe(70_000);
    expect(resolved.totals).toEqual({ ask: 1_000, bid: 2_000, source: "regular", description: null });
  });

  it("clears previousClose and bounds for a prior-day replay without collected previousClose and builds pastRows", () => {
    const pastReplay: ReplayView = {
      kind: "past",
      at: 1_763_943_600,
      book: PAST_VIEW,
      lastPrice: 69_000,
      previousClose: null,
      dayPrices: { open: null, high: null, low: null },
      trades: [],
    };
    const resolved = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: pastReplay,
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));

    expect(resolved.replayLocked).toBe(true);
    expect(resolved.view).toBe(PAST_VIEW);
    expect(resolved.headPrice).toBe(69_000);
    expect(resolved.headPreviousClose).toBeNull();
    expect(resolved.expected).toBeNull();
    expect(resolved.totals).toEqual({ ask: 300, bid: 400, source: "regular", description: null });
    expect(resolved.pastRows.length).toBeGreaterThan(0);
    expect(resolved.pastRows.every((row) => row.rate === null)).toBe(true);
  });

  it("uses collected previousClose for a prior-day replay while keeping bounds open", () => {
    const pastReplay: ReplayView = {
      kind: "past",
      at: 1_763_943_600,
      book: {
        ...PAST_VIEW,
        asks: [{ price: 120_100, quantity: 30, change: 0 }],
        bids: [{ price: 120_000, quantity: 40, change: 0 }],
      },
      lastPrice: 120_100,
      previousClose: 120_000,
      dayPrices: { open: null, high: null, low: null },
      trades: [],
    };
    const resolved = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: pastReplay,
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));

    expect(resolved.headPreviousClose).toBe(120_000);
    expect(resolved.replayRef).toEqual({ previousClose: 120_000, bounds: { lower: null, upper: null } });
    const askRow = resolved.pastRows.find((row) => row.price === 120_100);
    expect(askRow?.ask?.quantity).toBe(30);
    expect(askRow?.rate).toBeCloseTo(((120_100 - 120_000) / 120_000) * 100, 6);
  });

  it("returns empty view and null totals when replay has no coverage", () => {
    const resolved = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: undefined,
      symbolKind: "common",
      replay: { kind: "none", reason: "이 날은 자료가 없습니다", at: null },
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));

    expect(resolved.replayLocked).toBe(true);
    expect(resolved.view).toBeNull();
    expect(resolved.headPrice).toBeNull();
    expect(resolved.headPreviousClose).toBeNull();
    expect(resolved.totals).toEqual({ ask: null, bid: null, source: "regular", description: null });
  });

  it("15:30~15:40 NXT·통합 동시호가에서는 10호가를 6호가로 잘라 예상체결을 표시하고 KRX·NXT 불가 종목은 10호가를 유지한다", () => {
    const at1535 = Date.parse("2026-11-18T15:35:00+09:00") / 1000;
    const tenLevelView: BookView = {
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + 100 * i, quantity: 10 + i, change: 0 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 20 + i, change: 0 })),
      totalAsk: 1_000,
      totalBid: 2_000,
      expected: { price: 70_000, qty: 300 },
      t: at1535,
    };
    const base = {
      book: { phase: "live", view: tenLevelView } as BookState,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common" as const,
      replay: { kind: "live" as const },
      krxVi: null,
      nxtVi: null,
      nowSeconds: at1535,
      skipSpreadGap: false,
    };

    const nxt = resolveLadderMarket(ladderInput({ ...base, venue: "nxt", nxtEnabled: true }));
    expect(nxt.liveQuotes!.asks.map((l) => l.price)).toEqual([70_100, 70_200, 70_300]);
    expect(nxt.liveQuotes!.bids.map((l) => l.price)).toEqual([70_000, 69_900, 69_800]);
    expect(nxt.expected).toEqual({ price: 70_000, qty: 300 });
    expect(nxt.totals.source).toBe("regular");

    const combined = resolveLadderMarket(ladderInput({ ...base, venue: "combined", nxtEnabled: true }));
    expect(combined.liveQuotes!.asks).toHaveLength(3);
    expect(combined.liveQuotes!.bids).toHaveLength(3);
    expect(combined.expected).toEqual({ price: 70_000, qty: 300 });
    expect(combined.totals).toEqual({ ask: 1_000, bid: 2_000, source: "regular", description: null });

    const krx = resolveLadderMarket(ladderInput({ ...base, venue: "krx", nxtEnabled: true }));
    expect(krx.liveQuotes!.asks).toHaveLength(10);
    expect(krx.liveQuotes!.bids).toHaveLength(10);
    expect(krx.expected).toBeNull();
    expect(krx.totals).toEqual({ ask: 1_000, bid: 2_000, source: "regular", description: null });

    const nonNxt = resolveLadderMarket(ladderInput({ ...base, venue: "combined", nxtEnabled: false }));
    expect(nonNxt.liveQuotes!.asks).toHaveLength(10);
    expect(nonNxt.liveQuotes!.bids).toHaveLength(10);
    expect(nonNxt.expected).toBeNull();
    expect(nonNxt.totals).toEqual({ ask: 1_000, bid: 2_000, source: "regular", description: null });
  });

  it("15:52 NXT 애프터마켓의 총잔량은 어느 보기에서나 호가 총잔량이다", () => {
    const at1552 = Date.parse("2026-11-18T15:52:00+09:00") / 1000;
    const view: BookView = {
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + 100 * i, quantity: 1_121 + i, change: 0 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 1_143 + i, change: 0 })),
      totalAsk: 11_218,
      totalBid: 11_430,
      expected: null,
      t: at1552,
    };
    const base = {
      book: { phase: "live", view } as BookState,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common" as const,
      replay: { kind: "live" as const },
      krxVi: null,
      nxtVi: null,
      nowSeconds: at1552,
      skipSpreadGap: false,
    };

    const combined = resolveLadderMarket(ladderInput({ ...base, venue: "combined", nxtEnabled: true }));
    expect(combined.totals).toEqual({ ask: 11_218, bid: 11_430, source: "regular", description: null });

    const krx = resolveLadderMarket(ladderInput({ ...base, venue: "krx", nxtEnabled: true }));
    expect(krx.totals).toEqual({ ask: 11_218, bid: 11_430, source: "regular", description: null });
  });

  it("NXT VI 발동 중이면 nxt·combined에서 예상체결을 표시한다", () => {
    const at1000 = Date.parse("2026-11-18T10:00:00+09:00") / 1000;
    const view: BookView = { ...LIVE_VIEW, t: at1000 };
    const nxtVi = { symbol: "005930", market: "nxt" as const, active: true, direction: "up" as const, triggerPrice: 70_000, base: 69_500, triggeredAt: at1000, releasedAt: null };
    const base = {
      book: { phase: "live", view } as BookState,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common" as const,
      replay: { kind: "live" as const },
      krxVi: null,
      nxtVi,
      nowSeconds: at1000,
      skipSpreadGap: false,
      nxtEnabled: true,
    };

    expect(resolveLadderMarket(ladderInput({ ...base, venue: "nxt" })).expected).toEqual(LIVE_VIEW.expected);
    expect(resolveLadderMarket(ladderInput({ ...base, venue: "combined" })).expected).toEqual(LIVE_VIEW.expected);
    expect(resolveLadderMarket(ladderInput({ ...base, venue: "krx" })).expected).toBeNull();
  });

  it("viForExpected는 거래소에 맞는 VI 상태를 선택한다", () => {
    const at1000 = Date.parse("2026-11-18T10:00:00+09:00") / 1000;
    const krxIdle = { symbol: "005930", market: "krx" as const, active: false, direction: null, triggerPrice: null, base: 70_000, triggeredAt: null, releasedAt: null };
    const krxActive = { symbol: "005930", market: "krx" as const, active: true, direction: "up" as const, triggerPrice: 77_000, base: 70_000, triggeredAt: at1000, releasedAt: null };
    const nxtActive = { symbol: "005930", market: "nxt" as const, active: true, direction: "down" as const, triggerPrice: 63_000, base: 70_000, triggeredAt: at1000, releasedAt: null };

    expect(viForExpected(krxActive, nxtActive, [], { venue: "nxt", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(nxtActive);
    expect(viForExpected(krxIdle, nxtActive, [], { venue: "krx", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(krxIdle);
    expect(viForExpected(krxIdle, nxtActive, [], { venue: "combined", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(nxtActive);
    expect(viForExpected(krxActive, nxtActive, [], { venue: "combined", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(krxActive);
    expect(viForExpected(krxIdle, null, [], { venue: "combined", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(krxIdle);

    const krxReleasedEarly = { ...krxActive, active: false, triggeredAt: at1000 - 600, releasedAt: at1000 - 480 };
    const nxtReleasedLater = { ...nxtActive, active: false, triggeredAt: at1000, releasedAt: at1000 + 120 };
    expect(viForExpected(krxReleasedEarly, nxtReleasedLater, [], { venue: "combined", krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBe(nxtReleasedLater);
  });

  it("combined 보기에서 KRX 장전·장후 동시호가 중에는 활성 NXT VI가 KRX 동시호가를 가로채지 않는다", () => {
    const at0855 = Date.parse("2026-11-18T08:55:00+09:00") / 1000;
    const at1525 = Date.parse("2026-11-18T15:25:00+09:00") / 1000;
    const nxtViAt0855 = { symbol: "005930", market: "nxt" as const, active: true, direction: "up" as const, triggerPrice: 70_000, base: 69_500, triggeredAt: at0855 - 10, releasedAt: null };
    const nxtViAt1525 = { symbol: "005930", market: "nxt" as const, active: true, direction: "down" as const, triggerPrice: 70_000, base: 70_500, triggeredAt: at1525 - 10, releasedAt: null };
    const krxReleased = { symbol: "005930", market: "krx" as const, active: false, direction: "up" as const, triggerPrice: 71_000, base: 70_000, triggeredAt: at1525 - 3600, releasedAt: at1525 - 3480 };

    const opening = resolveLadderMarket(ladderInput({
      book: { phase: "live", view: { ...LIVE_VIEW, t: at0855 } },
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: null,
      nxtVi: nxtViAt0855,
      venue: "combined",
      nxtEnabled: true,
      nowSeconds: at0855,
      skipSpreadGap: false,
    }));
    expect(opening.activeVi).toBeNull();
    expect(opening.venueVi).toBeNull();
    expect(opening.expected).toEqual(LIVE_VIEW.expected);

    const closing = resolveLadderMarket(ladderInput({
      book: { phase: "live", view: { ...LIVE_VIEW, t: at1525 } },
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: krxReleased,
      nxtVi: nxtViAt1525,
      venue: "combined",
      nxtEnabled: true,
      nowSeconds: at1525,
      skipSpreadGap: false,
    }));
    expect(closing.activeVi).toBeNull();
    expect(closing.venueVi).toBe(krxReleased);
    expect(closing.expected).toEqual(LIVE_VIEW.expected);

    const nxtOnly = resolveLadderMarket(ladderInput({
      book: { phase: "live", view: { ...LIVE_VIEW, t: at1525 } },
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: krxReleased,
      nxtVi: nxtViAt1525,
      venue: "nxt",
      nxtEnabled: true,
      nowSeconds: at1525,
      skipSpreadGap: false,
    }));
    expect(nxtOnly.activeVi).toBe(nxtViAt1525);
    expect(nxtOnly.venueVi).toBe(nxtViAt1525);
  });

  it("combined 보기 08:50·09:00·15:20·15:30 경계에서 nowSeconds와 liveView.t가 어긋나도 활성 NXT VI가 KRX 동시호가 프레임을 가로채지 않는다", () => {
    const at = (clock: string) => Date.parse(`2026-11-18T${clock}+09:00`) / 1000;
    const base = {
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common" as const,
      replay: { kind: "live" as const },
      krxVi: null,
      venue: "combined" as const,
      nxtEnabled: true,
      skipSpreadGap: false,
    };

    const boundaries = [
      { now: at("15:19:59"), frame: at("15:20:00"), trig: at("15:19:30"), krxClosedAt: null },
      { now: at("15:30:00"), frame: at("15:29:59"), trig: at("15:29:30"), krxClosedAt: at("15:30:00") },
      { now: at("08:49:59"), frame: at("08:50:00"), trig: at("08:49:30"), krxClosedAt: null },
      { now: at("09:00:00"), frame: at("08:59:59"), trig: at("08:59:30"), krxClosedAt: null },
    ];
    for (const { now, frame, trig, krxClosedAt } of boundaries) {
      const nxtVi = { symbol: "005930", market: "nxt" as const, active: true, direction: "down" as const, triggerPrice: 70_000, base: 70_500, triggeredAt: trig, releasedAt: null };
      const resolved = resolveLadderMarket(ladderInput({
        ...base,
        book: { phase: "live", view: { ...LIVE_VIEW, t: frame } },
        nxtVi,
        nowSeconds: now,
        krxClosedAt,
      }));
      expect(resolved.activeVi).toBeNull();
      expect(resolved.venueVi).toBeNull();
      expect(resolved.expected).toBeNull();
    }

    const nxtViPost = { symbol: "005930", market: "nxt" as const, active: true, direction: "down" as const, triggerPrice: 70_000, base: 70_500, triggeredAt: at("15:29:30"), releasedAt: null };
    const afterClose = resolveLadderMarket(ladderInput({
      ...base,
      book: { phase: "live", view: { ...LIVE_VIEW, t: at("15:30:00") } },
      nxtVi: nxtViPost,
      nowSeconds: at("15:30:00"),
      krxClosedAt: at("15:30:00"),
    }));
    expect(afterClose.activeVi).toBe(nxtViPost);
    expect(afterClose.expected).toEqual(LIVE_VIEW.expected);
  });

  it("15:30:10 KRX 종가 체결 전에는 combined(nxtEnabled)가 10호가를 유지하고 체결 후 3호가로 축소하며 체결 전 예상가를 누출하지 않는다", () => {
    const at = (clock: string) => Date.parse(`2026-11-18T${clock}+09:00`) / 1000;
    const t153010 = at("15:30:10");
    const t153020 = at("15:30:20");
    const tenLevelView: BookView = {
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + 100 * i, quantity: 100 + i, change: 0 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 200 + i, change: 0 })),
      totalAsk: 1_000,
      totalBid: 2_000,
      expected: { price: 71_300, qty: 300 },
      t: t153010,
    };
    const base = {
      book: { phase: "live", view: tenLevelView } as BookState,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common" as const,
      replay: { kind: "live" as const },
      krxVi: null,
      nxtVi: null,
      venue: "combined" as const,
      nxtEnabled: true,
      skipSpreadGap: false,
    };

    const waiting = resolveLadderMarket(ladderInput({ ...base, nowSeconds: t153010, krxClosedAt: null }));
    expect(waiting.liveQuotes!.asks).toHaveLength(10);
    expect(waiting.liveQuotes!.bids).toHaveLength(10);
    expect(waiting.expected).toEqual({ price: 71_300, qty: 300 });

    const filledStaleFrame = resolveLadderMarket(ladderInput({ ...base, nowSeconds: t153020, krxClosedAt: t153020 }));
    expect(filledStaleFrame.liveQuotes!.asks).toHaveLength(3);
    expect(filledStaleFrame.liveQuotes!.bids).toHaveLength(3);
    expect(filledStaleFrame.expected).toBeNull();

    const filledFreshFrame = resolveLadderMarket(ladderInput({
      ...base,
      book: { phase: "live", view: { ...tenLevelView, t: t153020, expected: { price: 71_500, qty: 120 } } },
      nowSeconds: t153020,
      krxClosedAt: t153020,
    }));
    expect(filledFreshFrame.expected).toEqual({ price: 71_500, qty: 120 });
  });

  it("extractedRange가 있는 liveView는 liveQuotes로 전달하고 없거나 과거 복기에서는 붙이지 않는다", () => {
    const range = { maxAsk: 71_000, minBid: 69_100 };
    const withRange = resolveLadderMarket(ladderInput({
      book: { phase: "live", view: { ...LIVE_VIEW, extractedRange: range } },
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));
    expect(withRange.liveQuotes?.extractedRange).toEqual(range);

    const withoutRange = resolveLadderMarket(ladderInput({
      book: LIVE_BOOK,
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: { kind: "live" },
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));
    expect(withoutRange.liveQuotes?.extractedRange).toBeUndefined();

    const pastReplay = resolveLadderMarket(ladderInput({
      book: { phase: "live", view: { ...LIVE_VIEW, extractedRange: range } },
      lastPrice: 70_000,
      previousClose: 69_500,
      fundamentals: { lowerLimit: 48_650, upperLimit: 90_350 } as never,
      symbolKind: "common",
      replay: {
        kind: "past",
        at: 1_763_943_600,
        book: PAST_VIEW,
        lastPrice: 69_000,
        previousClose: 69_000,
        dayPrices: { open: null, high: null, low: null },
        trades: [],
      },
      krxVi: null,
      nowSeconds: 1_764_032_400,
      skipSpreadGap: false,
    }));
    expect(pastReplay.pastRows.every((row) => !row.askUnreceived && !row.bidUnreceived)).toBe(true);
  });
});
