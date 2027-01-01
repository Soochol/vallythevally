import { describe, expect, test } from "vitest";
import type { Quote } from "../api/generated/Quote";
import type { Venue } from "../api/generated/Venue";
import { type ExpectedQuoteContext, expectedPriceOf, keptPreviousClose, newerExpected, quoteAtExpected, shownPriceOf } from "./expectedQuote";

const TODAY = "2026-11-27";
const YESTERDAY = "2026-11-26";
const at = (clock: string, date = TODAY): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const tradedAt = (t: number, patch: Partial<Quote> = {}): Quote => ({ symbol: "005930", price: 35_400, change: 400, changeRate: 1.14, volume: 2_500_000, tradedMillionWon: 88_500, open: 35_050, t, source: "realtime", venue: "combined", ...patch });
const context = (patch: Partial<ExpectedQuoteContext> = {}): ExpectedQuoteContext => ({ venue: "combined", nxtEnabled: true, tradingHours: {}, now: at("08:55:01"), ...patch });
const expectedAt = (t: number, previousClose = 0) => ({ price: 35_700, previousClose, t });
const shownAt = (traded: Quote, clock: string, patch: Partial<ExpectedQuoteContext> = {}): boolean => quoteAtExpected(traded, expectedAt(at(clock)), context({ now: at(clock), ...patch })) !== null;

const PRE_MARKET_TRADE = tradedAt(at("08:49:59"));

test("예상체결가 시세는 가격·등락·시각만 바꾸고 거래량·거래대금·시가는 지킨다", () => {
  const quote = quoteAtExpected(PRE_MARKET_TRADE, expectedAt(at("08:55:01")), context());
  expect(quote).toEqual({ ...PRE_MARKET_TRADE, price: 35_700, change: 700, changeRate: (700 / 35_000) * 100, t: at("08:55:01"), source: "expected" });
});

test("마지막 체결과 같거나 이른 시각의 예상체결가는 쓰지 않는다", () => {
  const traded = tradedAt(at("08:55:01"));
  expect(["08:55:00", "08:55:01", "08:55:02"].map((clock) => shownAt(traded, clock))).toEqual([false, false, true]);
});

test("앱 거래소가 NXT이면 쓰지 않고 KRX이면 쓴다", () => {
  expect(shownAt(PRE_MARKET_TRADE, "08:55:01", { venue: "nxt" })).toBe(false);
  expect(shownAt(PRE_MARKET_TRADE, "08:55:01", { venue: "krx" })).toBe(true);
});

describe("장 시작 동시호가", () => {
  test.each([
    ["KRX 전용 종목은 08:49부터", false, [false, true, true]],
    ["NXT 거래 종목은 08:50부터", true, [false, false, true]],
    ["NXT 거래 종목도 KRX 보기에서는 08:49부터", true, [false, true, true], "krx"],
    ["NXT 거래 여부를 모르는 종목은 08:50부터", undefined, [false, false, true]],
  ] as const)("%s 쓴다", (_name, nxtEnabled, shown, venue: Venue = "combined") => {
    const traded = tradedAt(at("15:30:00", YESTERDAY));
    expect(["08:48:59", "08:49:00", "08:50:00"].map((clock) => shownAt(traded, clock, { nxtEnabled, venue }))).toEqual(shown);
  });

  test("첫 정규장 체결 전이면 09:00 뒤에도 쓰고, 정규장 체결 뒤 VI의 예상체결가는 쓰지 않는다", () => {
    expect(shownAt(PRE_MARKET_TRADE, "09:01:30")).toBe(true);
    expect(shownAt(tradedAt(at("09:00:00")), "09:01:30")).toBe(false);
    expect(shownAt(tradedAt(at("10:00:00")), "10:01:00")).toBe(false);
  });
});

describe("장 마감 동시호가", () => {
  test("15:20부터 15:33 전까지 종가 체결이 없을 때만 쓴다", () => {
    const traded = tradedAt(at("15:19:58"));
    expect(["15:19:59", "15:20:00", "15:30:00", "15:32:59", "15:33:00"].map((clock) => shownAt(traded, clock))).toEqual([false, true, true, true, false]);
    expect(shownAt(tradedAt(at("15:30:00")), "15:31:00")).toBe(false);
  });
});

test("개장 지연일(10:00 개장)은 동시호가 구간이 서버 달력의 시간을 따른다", () => {
  const delayed = { tradingHours: { "20261127": { openMinute: 600, closeMinute: 990 } } };
  expect(["08:55:00", "09:49:59", "09:50:00", "10:00:30"].map((clock) => shownAt(tradedAt(at("08:40:00")), clock, delayed))).toEqual([false, false, true, true]);
  const traded = tradedAt(at("15:00:00"));
  expect(["15:25:00", "16:19:59", "16:20:00", "16:32:59", "16:33:00"].map((clock) => shownAt(traded, clock, delayed))).toEqual([false, false, true, true, false]);
});

describe("전일 종가", () => {
  const changeFrom = (traded: Quote, patch: Partial<ExpectedQuoteContext> = {}): number | undefined => quoteAtExpected(traded, expectedAt(at("08:55:01")), context(patch))?.change;

  test("당일 체결이면 현재가에서 전일대비를 뺀 값이다", () => {
    expect(changeFrom(PRE_MARKET_TRADE)).toBe(700);
  });

  test("전날 KRX 마감 체결이면 그 가격이다", () => {
    expect(changeFrom(tradedAt(at("15:30:00", YESTERDAY)))).toBe(300);
    expect(changeFrom(tradedAt(at("15:32:59", YESTERDAY)))).toBe(300);
  });

  test("전날 NXT 애프터마켓 가격이면 KRX 종가를 알 수 없어 쓰지 않고, KRX 전용이거나 앱 거래소가 KRX이면 그 가격이다", () => {
    const afterMarket = tradedAt(at("19:50:00", YESTERDAY));
    expect(changeFrom(afterMarket)).toBeUndefined();
    expect(changeFrom(afterMarket, { nxtEnabled: undefined })).toBeUndefined();
    expect(changeFrom(afterMarket, { nxtEnabled: false })).toBe(300);
    expect(changeFrom(afterMarket, { venue: "krx" })).toBe(300);
  });

  test("KRX에서만 거래되면 정규장 전에 받은 시각이 당일이어도 들고 있던 가격이고, 정규장 체결 뒤에는 전일대비를 뺀 값이다", () => {
    const heldWithSnapshotTime = tradedAt(at("08:54:30"), { source: "polled" });
    expect(changeFrom(heldWithSnapshotTime, { nxtEnabled: false })).toBe(300);
    expect(changeFrom(heldWithSnapshotTime, { venue: "krx" })).toBe(300);
    expect(quoteAtExpected(tradedAt(at("15:19:58")), expectedAt(at("15:25:00")), context({ nxtEnabled: false, now: at("15:25:00") }))?.change).toBe(700);
  });

  test("0 이하이면 쓰지 않는다", () => {
    expect(changeFrom({ ...PRE_MARKET_TRADE, price: 400 })).toBeUndefined();
    expect(changeFrom(tradedAt(at("15:30:00", YESTERDAY), { price: 0 }))).toBeUndefined();
  });
});

describe("당일 거래량이 0인 시세", () => {
  const untraded = (t: number, patch: Partial<Quote> = {}): Quote => tradedAt(t, { volume: 0, tradedMillionWon: 0, source: "polled", ...patch });
  const changeAt = (quote: Quote, clock: string, patch: Partial<ExpectedQuoteContext> = {}, date = TODAY): number | undefined => quoteAtExpected(quote, expectedAt(at(clock, date)), context({ now: at(clock, date), ...patch }))?.change;

  test("시각이 예상체결가보다 늦거나 09:00 뒤여도 체결 시각으로 보지 않고 예상체결가를 쓴다", () => {
    expect(changeAt(untraded(at("09:00:05"), { change: 0 }), "08:59:58", { nxtEnabled: false })).toBe(300);
    expect(changeAt(untraded(at("09:00:05")), "08:59:58")).toBe(700);
    expect(changeAt(untraded(at("15:31:00"), { change: 0 }), "15:29:58", { nxtEnabled: false })).toBe(300);
  });

  test("거래량이 생긴 첫 체결부터는 쓰지 않는다", () => {
    expect(changeAt(untraded(at("09:00:05"), { volume: 1 }), "08:59:58")).toBeUndefined();
  });

  test("전날 받은 예상체결가는 쓰지 않는다", () => {
    expect(changeAt(untraded(at("08:00:00")), "15:29:58", {}, YESTERDAY)).toBeUndefined();
  });
});

describe("지난 예상체결가", () => {
  const shownNow = (traded: Quote, expectedT: number, now: number): boolean => quoteAtExpected(traded, expectedAt(expectedT), context({ now })) !== null;
  const lastWeekTrade = tradedAt(at("10:00:00", "2026-11-20"));

  test("다른 날에 받은 예상체결가는 그 종목의 체결이 더 오래되었어도 쓰지 않는다", () => {
    for (const expectedT of [at("08:55:01", YESTERDAY), at("15:29:58", YESTERDAY)]) {
      expect(shownNow(lastWeekTrade, expectedT, expectedT)).toBe(true);
      expect(["00:00:00", "08:30:00", "08:55:00", "15:25:00"].map((clock) => shownNow(lastWeekTrade, expectedT, at(clock)))).toEqual([false, false, false, false]);
    }
  });

  test("장 시작 동시호가의 값은 종가 동시호가가 시작되면 쓰지 않고, 종가 동시호가의 값은 쓴다", () => {
    const untraded = tradedAt(at("15:30:00", YESTERDAY));
    expect(["09:00:10", "15:19:59", "15:20:00", "18:00:00"].map((clock) => shownNow(untraded, at("08:59:58"), at(clock)))).toEqual([true, true, false, false]);
    expect(shownNow(untraded, at("15:25:00"), at("15:25:00"))).toBe(true);
  });
});

describe("허브가 아는 전일 종가", () => {
  test("0보다 크면 추정하지 않고 그 값으로 등락을 계산한다", () => {
    const afterMarket = tradedAt(at("19:50:00", YESTERDAY));
    for (const nxtEnabled of [true, false, undefined]) {
      const quote = quoteAtExpected(afterMarket, expectedAt(at("08:55:01"), 34_000), context({ nxtEnabled }));
      expect(quote).toMatchObject({ price: 35_700, change: 1_700, changeRate: 5, source: "expected" });
    }
  });
});

describe("종목 줄에 보일 값", () => {
  const live: Quote = { symbol: "005930", price: 101_970, change: 2_970, changeRate: 3, volume: 0, t: 0, source: "expected", venue: "combined" };

  test("시세가 있으면 저장된 값보다 먼저 쓰고 예상체결가일 때만 예상으로 알린다", () => {
    expect(shownPriceOf(live, { price: 99_000, changeRate: -1 })).toEqual({ price: 101_970, changeRate: 3, expected: true });
    expect(shownPriceOf({ ...live, source: "realtime" }, { price: 99_000 })).toEqual({ price: 101_970, changeRate: 3, expected: false });
  });

  test("시세가 없으면 저장된 값을 예상 표시 없이 쓰고 그것도 없으면 비운다", () => {
    expect(shownPriceOf(undefined, { price: 99_000, changeRate: -1 })).toEqual({ price: 99_000, changeRate: -1, expected: false });
    expect(shownPriceOf(null)).toEqual({ price: null, changeRate: null, expected: false });
  });
});

describe("실시간 값 이어 받기", () => {
  const closedAt = (clock: string, previousClose: number, date = TODAY) => ({ atMs: at(clock, date) * 1000, previousClose });

  test("전일 종가가 빠진 값은 같은 날 받은 전일 종가를 이어 쓴다", () => {
    expect(keptPreviousClose(closedAt("09:01:00", 0), closedAt("09:00:00", 35_000))).toBe(35_000);
    expect(keptPreviousClose(closedAt("09:01:00", 34_000), closedAt("09:00:00", 35_000))).toBe(34_000);
  });

  test("날이 바뀌면 전날의 전일 종가를 이어 쓰지 않는다", () => {
    expect(keptPreviousClose(closedAt("09:01:00", 0), closedAt("15:00:00", 35_000, YESTERDAY))).toBe(0);
    expect(keptPreviousClose(closedAt("09:01:00", 0), null)).toBe(0);
  });

  test("가격이 없는 예상체결가는 버리고 더 이른 값은 받아 둔 값을 바꾸지 않는다", () => {
    expect(expectedPriceOf({ atMs: 1_000, price: 0, previousClose: 100 })).toBeNull();
    const known = expectedAt(200);
    expect(newerExpected(expectedAt(199), known)).toBe(known);
    expect(newerExpected(expectedAt(200, 1), known)).toEqual(expectedAt(200, 1));
  });
});
