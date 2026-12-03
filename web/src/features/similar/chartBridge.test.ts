import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { findDateIndices } from "./chartBridge";

function makeBar(isoDate: string): Bar {
  const ms = Date.parse(`${isoDate}T09:00:00+09:00`);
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
    expect(findDateIndices(bars, "2026-10-01", "2026-10-07", true)).toBeNull();
  });

  it("returns clamped indices when no older bars exist or range is fully loaded", () => {
    expect(findDateIndices(bars, "2026-10-01", "2026-10-07", false)).toEqual({ startIdx: 0, endIdx: 2 });
    expect(findDateIndices(bars, "2026-10-06", "2026-10-08", true)).toEqual({ startIdx: 1, endIdx: 3 });
  });
});
