import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { barsForTradingDays, findDateIndices } from "./chartBridge";

function makeBar(isoDate: string, kstTime = "09:00:00"): Bar {
  const ms = Date.parse(`${isoDate}T${kstTime}+09:00`);
  return {
    t: Math.floor(ms / 1000),
    o: 10_000,
    h: 10_200,
    l: 9_900,
    c: 10_100,
    v: 100_000,
  };
}

describe("similar chartBridge findDateIndices", () => {
  const bars: readonly Bar[] = [
    makeBar("2026-10-05"),
    makeBar("2026-10-06"),
    makeBar("2026-10-07"),
    makeBar("2026-10-08"),
  ];

  it("returns null when range straddles bars[0] and older bars remain unloaded", () => {
    expect(findDateIndices(bars, "2026-10-01", "2026-10-07", true, "D")).toBeNull();
  });

  it("returns clamped indices when no older bars exist or range is fully loaded", () => {
    expect(findDateIndices(bars, "2026-10-01", "2026-10-07", false, "D")).toEqual({ startIdx: 0, endIdx: 2 });
    expect(findDateIndices(bars, "2026-10-06", "2026-10-08", true, "D")).toEqual({ startIdx: 1, endIdx: 3 });
  });

  it("maps a range that starts and ends on market holidays to the bars inside it", () => {
    const withGap: readonly Bar[] = [
      makeBar("2026-10-02"),
      makeBar("2026-10-05"),
      makeBar("2026-10-06"),
      makeBar("2026-10-12"),
    ];
    expect(findDateIndices(withGap, "2026-10-03", "2026-10-11", true, "D")).toEqual({ startIdx: 1, endIdx: 2 });
    expect(findDateIndices(withGap, "2026-10-03", "2026-10-04", true, "D")).toBeNull();
  });

  it("returns null for ranges entirely outside the loaded bars", () => {
    expect(findDateIndices(bars, "2026-09-01", "2026-09-30", false, "D")).toBeNull();
    expect(findDateIndices(bars, "2026-11-01", "2026-11-30", false, "D")).toBeNull();
    expect(findDateIndices(bars, "2026-11-01", "2026-11-30", true, "D")).toBeNull();
    expect(findDateIndices(bars, "2026-10-08", "2026-10-05", false, "D")).toBeNull();
    expect(findDateIndices([], "2026-10-05", "2026-10-08", false, "D")).toBeNull();
  });

  it("clamps the end to the last bar and the start to the first bar when nothing older remains", () => {
    expect(findDateIndices(bars, "2026-10-07", "2026-12-31", true, "D")).toEqual({ startIdx: 2, endIdx: 3 });
    expect(findDateIndices(bars, "2026-09-01", "2026-10-05", false, "D")).toEqual({ startIdx: 0, endIdx: 0 });
  });

  it("keeps the whole KST day for bars stamped at its first and last second", () => {
    const edges: readonly Bar[] = [makeBar("2026-10-05", "00:00:00"), makeBar("2026-10-06", "23:59:59")];
    expect(findDateIndices(edges, "2026-10-05", "2026-10-05", true, "D")).toEqual({ startIdx: 0, endIdx: 0 });
    expect(findDateIndices(edges, "2026-10-06", "2026-10-06", true, "D")).toEqual({ startIdx: 1, endIdx: 1 });
    expect(findDateIndices(edges, "2026-10-05", "2026-10-06", true, "D")).toEqual({ startIdx: 0, endIdx: 1 });
  });

  it("maps a daily range onto the weekly and monthly bars that contain it", () => {
    const weekly: readonly Bar[] = [
      makeBar("2026-09-28", "00:00:00"),
      makeBar("2026-10-05", "00:00:00"),
      makeBar("2026-10-12", "00:00:00"),
      makeBar("2026-10-19", "00:00:00"),
    ];
    expect(findDateIndices(weekly, "2026-10-07", "2026-10-14", true, "W")).toEqual({ startIdx: 1, endIdx: 2 });
    expect(findDateIndices(weekly, "2026-10-08", "2026-10-09", true, "W")).toEqual({ startIdx: 1, endIdx: 1 });
    const monthly: readonly Bar[] = [makeBar("2026-09-01", "00:00:00"), makeBar("2026-10-01", "00:00:00"), makeBar("2026-11-02", "00:00:00")];
    expect(findDateIndices(monthly, "2026-10-07", "2026-10-21", true, "M")).toEqual({ startIdx: 1, endIdx: 1 });
  });

  it("maps a daily range onto every intraday bar of its first through last day", () => {
    const minutes: readonly Bar[] = [
      makeBar("2026-10-05", "15:20:00"),
      makeBar("2026-10-06", "09:00:00"),
      makeBar("2026-10-06", "15:20:00"),
      makeBar("2026-10-07", "09:00:00"),
      makeBar("2026-10-07", "15:20:00"),
      makeBar("2026-10-08", "09:00:00"),
    ];
    expect(findDateIndices(minutes, "2026-10-06", "2026-10-07", true, "10m")).toEqual({ startIdx: 1, endIdx: 4 });
  });

  it("reads only O(log n) bars", () => {
    const dayMs = 86_400_000;
    const origin = Date.parse("2000-01-03T09:00:00+09:00");
    const many: Bar[] = Array.from({ length: 20_000 }, (_, i) => ({
      ...makeBar("2026-10-05"),
      t: Math.floor((origin + i * dayMs) / 1000),
    }));
    let reads = 0;
    const counted = new Proxy(many, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const startDate = new Date(origin + 12_000 * dayMs).toISOString().slice(0, 10);
    const endDate = new Date(origin + 12_004 * dayMs).toISOString().slice(0, 10);
    expect(findDateIndices(counted, startDate as never, endDate as never, true, "D")).toEqual({ startIdx: 12_000, endIdx: 12_004 });
    expect(reads).toBeLessThan(80);
  });

  it("computes barsForTradingDays for 120m and 240m", () => {
    expect(barsForTradingDays(1, "120m")).toBe(4);
    expect(barsForTradingDays(1, "240m")).toBe(2);
    expect(barsForTradingDays(5, "120m")).toBe(20);
    expect(barsForTradingDays(5, "240m")).toBe(10);
  });
});
