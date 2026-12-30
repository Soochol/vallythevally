import { describe, expect, it } from "vitest";
import type { TapeVelocityPoint } from "../../api/generated/TapeVelocityPoint";
import {
  applyLiveTradeToTape,
  formatTapeMetric,
  formatTapeStrength,
  type LiveTapeBucket,
  tapeMetricLabel,
  tapeMetricValue,
} from "./tapeVelocity";

describe("tapeVelocity", () => {
  it("splits a trade without a side evenly between buy and sell", () => {
    const at = Math.floor(Date.parse("2026-11-27T15:30:00+09:00") / 1000);
    const point = applyLiveTradeToTape(new Map(), new Map(), { t: at, price: 10000, qty: 100, venue: "krx", strength: null, unsided: true }, "1m");
    expect(point).toMatchObject({ turnoverMillionWon: 1, buyRatioPct: 50 });
  });

  it("accumulates live trades into 1m TPS, turnover, buy ratio, and strength", () => {
    const buckets = new Map<number, LiveTapeBucket>();
    const points = new Map<number, TapeVelocityPoint>();
    const baseT = Math.floor(Date.parse("2026-11-27T09:05:10+09:00") / 1000);

    applyLiveTradeToTape(buckets, points, { t: baseT, price: 10000, qty: 100, venue: null, strength: 112.5 }, "1m");
    const pt = applyLiveTradeToTape(buckets, points, { t: baseT + 5, price: 10000, qty: -50, venue: null, strength: 108.0 }, "1m");

    expect(pt).not.toBeNull();
    expect(pt!.tps).toBeCloseTo(2 / 60);
    expect(pt!.turnoverMillionWon).toBeCloseTo(1.5);
    expect(pt!.buyRatioPct).toBeCloseTo((100 / 150) * 100);
    expect(pt!.strength).toBe(108.0);
    expect(tapeMetricValue(pt!, "tps")).toBeCloseTo(2 / 60);
    expect(tapeMetricValue(pt!, "turnover")).toBeCloseTo(1.5);
    expect(tapeMetricValue(pt!, "buyRatio")).toBeCloseTo((100 / 150) * 100);
  });

  it("preserves HTTP buyRatioPct when live ticks arrive on an existing bucket", () => {
    const buckets = new Map<number, LiveTapeBucket>();
    const points = new Map<number, TapeVelocityPoint>();
    const bucketT = Math.floor(Date.parse("2026-11-27T09:05:00+09:00") / 1000);
    points.set(bucketT, { t: bucketT, tps: 2.0, turnoverMillionWon: 500, buyRatioPct: 80, strength: 130 });

    const pt = applyLiveTradeToTape(
      buckets,
      points,
      { t: bucketT + 15, price: 100_000, qty: -1, venue: "krx", strength: 129.5 },
      "1m",
    );

    expect(pt).not.toBeNull();
    expect(pt!.turnoverMillionWon).toBeCloseTo(500.1, 4);
    expect(pt!.buyRatioPct).toBeCloseTo((400 / 500.1) * 100, 2);
    expect(pt!.strength).toBe(129.5);
  });

  it("formats tape velocity metrics and strength cleanly", () => {
    expect(tapeMetricLabel("tps")).toBe("체결속도");
    expect(tapeMetricLabel("turnover")).toBe("체결대금");
    expect(tapeMetricLabel("buyRatio")).toBe("매수우위");
    expect(formatTapeMetric(2.54, "tps")).toBe("2.5/초");
    expect(formatTapeMetric(150, "turnover")).toBe("1.50억");
    expect(formatTapeMetric(12.4, "turnover")).toBe("12.4백만");
    expect(formatTapeMetric(-5, "turnover")).toBe("—");
    expect(formatTapeMetric(64.28, "buyRatio")).toBe("64.3%");
    expect(formatTapeStrength(118.42)).toBe("118.4%");
    expect(formatTapeStrength(undefined)).toBe("—");
  });

  it("accumulates live trades for 120m and 240m using KST buckets and exact period seconds", () => {
    const tradeT = Math.floor(Date.parse("2026-11-27T09:05:10+09:00") / 1000);
    const kst0800 = Math.floor(Date.parse("2026-11-27T08:00:00+09:00") / 1000);

    for (const [period, periodSec] of [["120m", 7200], ["240m", 14400]] as const) {
      const buckets = new Map<number, LiveTapeBucket>();
      const points = new Map<number, TapeVelocityPoint>();
      applyLiveTradeToTape(buckets, points, { t: tradeT, price: 10000, qty: 100, venue: null, strength: 110 }, period);
      const pt = applyLiveTradeToTape(buckets, points, { t: tradeT + 5, price: 10000, qty: -100, venue: null, strength: 105 }, period);
      expect(pt).not.toBeNull();
      expect(pt!.t).toBe(kst0800);
      expect(pt!.tps).toBeCloseTo(2 / periodSec, 8);
      expect(pt!.turnoverMillionWon).toBeCloseTo(2.0);
      expect(pt!.buyRatioPct).toBeCloseTo(50);
    }
  });
});
