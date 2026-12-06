import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import { PHONE_SPARKLINE_REFRESH_MS } from "../phone-ui";
import { PHONE_SPARKLINE_MAX_POINTS, PhoneSparklineBook } from "./sparklineBook";

function makeQuote(price: number, change: number): Quote {
  return {
    symbol: "005930",
    price,
    change,
    changeRate: (change / Math.max(1, price - change)) * 100,
    volume: 10_000,
    t: 1_794_186_000,
    venue: "combined",
    tradedMillionWon: 700,
    source: "realtime",
  };
}

describe("PhoneSparklineBook", () => {
  it("seeds [prevClose, price] on first quote", () => {
    const book = new PhoneSparklineBook();
    const first = book.record("005930", makeQuote(71_000, 1_000), 1_000);
    expect(first).toEqual({
      values: [70_000, 71_000],
      prevClose: 70_000,
      lastSampleAt: 1_000,
    });
  });

  it("throttles updates within 60s and returns exact same array reference", () => {
    const book = new PhoneSparklineBook();
    const first = book.record("005930", makeQuote(71_000, 1_000), 10_000)!;
    const within = book.record("005930", makeQuote(72_500, 2_500), 10_000 + PHONE_SPARKLINE_REFRESH_MS - 1)!;
    expect(within).toBe(first);
    expect(within.values).toBe(first.values);

    const after = book.record("005930", makeQuote(72_500, 2_500), 10_000 + PHONE_SPARKLINE_REFRESH_MS)!;
    expect(after).not.toBe(first);
    expect(after.values).toEqual([70_000, 71_000, 72_500]);
  });

  it("caps series length at 40 points", () => {
    const book = new PhoneSparklineBook();
    let now = 0;
    let entry = book.record("005930", makeQuote(70_000, 0), now)!;
    for (let i = 1; i <= 50; i++) {
      now += PHONE_SPARKLINE_REFRESH_MS;
      entry = book.record("005930", makeQuote(70_000 + i * 100, i * 100), now)!;
    }
    expect(entry.values).toHaveLength(PHONE_SPARKLINE_MAX_POINTS);
    expect(entry.values[entry.values.length - 1]).toBe(75_000);
    expect(entry.values[0]).toBe(71_100);
  });
});
