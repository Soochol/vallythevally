import { expect, test } from "vitest";
import type { Quote } from "../api/generated/Quote";
import {
  expectedOpeningQuote,
  isBeforeRegularOpen,
  isKrxOnly,
  isOpeningAuction,
  isTodayPrice,
  isTradingSession,
  openingAuctionAt,
  regularOpenAt,
} from "./krxOpening";

const at = (clock: string, date = "2026-11-27"): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const held: Quote = { symbol: "069500", price: 35_400, change: 400, changeRate: 1.14, volume: 2_500_000, tradedMillionWon: 88_500, t: at("15:30:00", "2026-11-26"), source: "polled", venue: "combined" };

test("NXT 거래가 없다고 확인된 종목만 KRX 전용이고 지수와 정보 없는 종목은 아니다", () => {
  expect(isKrxOnly("069500", { nxtEnabled: false })).toBe(true);
  expect(isKrxOnly("005930", { nxtEnabled: true })).toBe(false);
  expect(isKrxOnly("IDX:001", { nxtEnabled: false })).toBe(false);
  expect(isKrxOnly("069500", undefined)).toBe(false);
});

test("거래일 08:00부터 20:00까지만 판정하고 휴장일과 주말은 판정하지 않는다", () => {
  expect(isTradingSession(at("07:59:59"), false)).toBe(false);
  expect(isTradingSession(at("08:00:00"), false)).toBe(true);
  expect(isTradingSession(at("08:37:00"), true)).toBe(false);
  expect(isTradingSession(at("08:37:00", "2026-11-28"), undefined)).toBe(false);
});

test("동시호가 구간은 08:49:00부터 09:00:00 전까지다", () => {
  expect(["08:48:59", "08:49:00", "08:59:59", "09:00:00"].map((clock) => isOpeningAuction(at(clock)))).toEqual([false, true, true, false]);
});

test.each([
  ["전날 체결", { t: held.t, source: "polled" }, "08:20:00", "08:37:00", false],
  ["장전 시간외 종가 체결", { t: at("08:35:00"), source: "realtime" }, "08:35:00", "08:55:00", false],
  ["08:49 전 예상체결", { t: at("08:48:59"), source: "expected" }, "08:48:59", "08:49:30", false],
  ["08:49 뒤 예상체결", { t: at("08:49:00"), source: "expected" }, "08:49:00", "08:49:30", true],
  ["09:00 체결", { t: at("09:00:00"), source: "realtime" }, "09:00:00", "09:00:00", true],
  ["09:00 뒤에 남은 전날 체결", { t: held.t, source: "polled" }, "08:37:00", "10:00:00", false],
  ["09:00 뒤에 새로 받은 전날 체결", { t: held.t, source: "polled" }, "09:00:01", "10:00:00", true],
] as const)("%s의 오늘 값 판정", (_name, quote, receivedAt, now, today) => {
  expect(isTodayPrice(quote, at(receivedAt), at(now))).toBe(today);
});

test("예상체결가의 등락은 들고 있던 마지막 가격을 전일 종가로 계산하고 거래량·거래대금은 지킨다", () => {
  const opening = expectedOpeningQuote(held, { price: 35_700, t: at("08:50:10") });
  expect(opening).toMatchObject({ price: 35_700, change: 300, volume: 2_500_000, tradedMillionWon: 88_500, source: "expected", t: at("08:50:10") });
  expect(opening?.changeRate).toBeCloseTo((300 / 35_400) * 100, 9);
  expect(expectedOpeningQuote({ ...held, price: 35_700, change: 300, source: "expected" }, { price: 35_500, t: at("08:50:11") })?.change).toBe(100);
  expect(expectedOpeningQuote({ ...held, price: 0 }, { price: 35_500, t: at("08:50:11") })).toBeNull();
});

test("개장 지연일(10:00 개장)은 개장 전·동시호가·오늘 가격 기준이 09:49과 10:00으로 이동한다", () => {
  const csat = { openMinute: 600, closeMinute: 990 };
  expect(openingAuctionAt(at("09:00:00"), csat)).toBe(at("09:49:00"));
  expect(regularOpenAt(at("09:00:00"), csat)).toBe(at("10:00:00"));
  expect(isBeforeRegularOpen(at("09:59:59"), false, csat)).toBe(true);
  expect(isBeforeRegularOpen(at("10:00:00"), false, csat)).toBe(false);
  expect(
    ["08:55:00", "09:48:59", "09:49:00", "09:59:59", "10:00:00"].map((clock) => isOpeningAuction(at(clock), csat)),
  ).toEqual([false, false, true, true, false]);
  expect(isTodayPrice({ t: at("09:48:59"), source: "expected" }, at("09:48:59"), at("09:49:30"), csat)).toBe(false);
  expect(isTodayPrice({ t: at("09:49:00"), source: "expected" }, at("09:49:00"), at("09:49:30"), csat)).toBe(true);
  expect(isTodayPrice({ t: at("09:35:00"), source: "realtime" }, at("09:35:00"), at("09:55:00"), csat)).toBe(false);
  expect(isTodayPrice({ t: at("10:00:00"), source: "realtime" }, at("10:00:00"), at("10:00:00"), csat)).toBe(true);
});
