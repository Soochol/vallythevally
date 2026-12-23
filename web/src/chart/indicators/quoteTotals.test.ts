import { expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import {
  avgTurnoverPerMinAt,
  barTurnoverPerMinute,
  formatQuoteRatio,
  formatNetQuoteTotal,
  formatQuoteTotalValue,
  netQuoteTotal,
  periodMinutes,
  quoteRatioValue,
  readQuoteRatio,
  turnoverWindowBars,
} from "./quoteTotals";

const T0 = Date.parse("2026-11-23T15:28:00+09:00") / 1000;
const DAY2 = Date.parse("2026-11-24T09:00:00+09:00") / 1000;

const bar = (t: number, price: number, v: number): Bar => ({
  t: t as UnixSeconds,
  o: price,
  h: price,
  l: price,
  c: price,
  v,
});

const SAMPLE_PT: QuoteTotalPoint = {
  t: T0 as UnixSeconds,
  ask: 60_000,
  bid: 110_000,
  askWon: 12_000_000_000,
  bidWon: 22_000_000_000,
  askBandWon: 5_000_000_000,
  bidBandWon: 8_000_000_000,
  askSpanPpm: 5_000,
  bidSpanPpm: 4_000,
};

test("주기별 봉 분 수와 20분 이동평균 창 크기를 계산한다", () => {
  expect(periodMinutes("1m")).toBe(1);
  expect(periodMinutes("3m")).toBe(3);
  expect(periodMinutes("5m")).toBe(5);
  expect(periodMinutes("30m")).toBe(30);
  expect(periodMinutes("60m")).toBe(60);
  expect(periodMinutes("120m")).toBe(120);
  expect(periodMinutes("240m")).toBe(240);

  expect(turnoverWindowBars("1m")).toBe(20);
  expect(turnoverWindowBars("3m")).toBe(7);
  expect(turnoverWindowBars("5m")).toBe(4);
  expect(turnoverWindowBars("10m")).toBe(2);
  expect(turnoverWindowBars("15m")).toBe(2);
  expect(turnoverWindowBars("30m")).toBe(1);
  expect(turnoverWindowBars("60m")).toBe(1);
  expect(turnoverWindowBars("120m")).toBe(1);
  expect(turnoverWindowBars("240m")).toBe(1);

  const sampleBars = [bar(T0, 100_000, 12_000)];
  expect(avgTurnoverPerMinAt(sampleBars, 0, "120m")).toBeCloseTo(10_000_000, 3);
  expect(avgTurnoverPerMinAt(sampleBars, 0, "240m")).toBeCloseTo(5_000_000, 3);
});

test("총잔량 값은 두 단위 모두 매도에서 매수를 뺀 값이다", () => {
  expect(netQuoteTotal("shares", SAMPLE_PT)).toBe(-50_000);
  expect(netQuoteTotal("won", SAMPLE_PT)).toBe(-10_000_000_000);
  expect(netQuoteTotal("shares", { ...SAMPLE_PT, ask: 110_000, bid: 60_000 })).toBe(50_000);
});

test("분당 거래대금 이동평균은 첫 봉 구간과 날짜 경계를 이어서 계산한다", () => {
  const bars: Bar[] = [
    bar(T0, 100_000, 5_000),
    bar(T0 + 300, 100_000, 10_000),
    bar(DAY2, 100_000, 15_000),
    bar(DAY2 + 300, 100_000, 20_000),
    bar(DAY2 + 600, 100_000, 25_000),
  ];
  expect(barTurnoverPerMinute(bars[0]!, 5)).toBe(100_000_000);

  [100_000_000, 150_000_000, 200_000_000, 250_000_000, 350_000_000].forEach((expected, i) => {
    expect(avgTurnoverPerMinAt(bars, i, "5m")).toBeCloseTo(expected, 3);
  });
});

test("단위별 범례 서식은 매도가 많으면 +, 매수가 많으면 −를 붙인다", () => {
  expect(formatQuoteTotalValue("shares", 61_287)).toBe("6만");
  expect(formatQuoteTotalValue("won", 12_340_000_000)).toBe("123억");
  expect(formatNetQuoteTotal("shares", 61_287)).toBe("+6만");
  expect(formatNetQuoteTotal("won", -12_340_000_000)).toBe("−123억");
  expect(formatNetQuoteTotal("shares", 0)).toBe(formatQuoteTotalValue("shares", 0));
});

test("호가비 판독과 포맷은 한쪽·양쪽 0을 구분한다", () => {
  expect(readQuoteRatio({ ask: 134, bid: 100 })).toEqual({ kind: "value", ratio: 1.34 });
  expect(readQuoteRatio({ ask: 50, bid: 100 })).toEqual({ kind: "value", ratio: 0.5 });
  expect(readQuoteRatio({ ask: 100, bid: 0 })).toEqual({ kind: "noBid" });
  expect(readQuoteRatio({ ask: 0, bid: 100 })).toEqual({ kind: "noAsk" });
  expect(readQuoteRatio({ ask: 0, bid: 0 })).toEqual({ kind: "empty" });
  expect(readQuoteRatio(undefined)).toEqual({ kind: "empty" });

  expect(quoteRatioValue({ ask: 200, bid: 100 })).toBe(2);
  expect(quoteRatioValue({ ask: 100, bid: 0 })).toBeNull();
  expect(quoteRatioValue({ ask: 0, bid: 100 })).toBeNull();
  expect(quoteRatioValue({ ask: 0, bid: 0 })).toBeNull();

  expect(formatQuoteRatio(1.344)).toBe("1.34배");
  expect(formatQuoteRatio(2)).toBe("2.00배");
  expect(formatQuoteRatio(0.5)).toBe("0.50배");
});
