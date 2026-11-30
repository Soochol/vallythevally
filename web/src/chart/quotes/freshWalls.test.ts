import { describe, expect, it } from "vitest";
import type { FreshWall } from "../../api/generated/FreshWall";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { validateNonTechnicalSpec } from "../indicators/validate";
import { readSpecShape } from "../settings";
import { barDates } from "./freshWallFeed";
import {
  absorbMinutes,
  type FreshWallBand,
  FreshWallBook,
  formatWallSummary,
  MIN_WALL_OPACITY,
  sameWall,
  WALL_MATCH_TOLERANCE_MS,
  wallBarSpan,
  wallOpacity,
} from "./freshWalls";

const T0 = Date.parse("2026-11-25T09:00:00+09:00");

const wall = (over: Partial<FreshWall> = {}): FreshWall => ({
  id: 1,
  side: "ask",
  lowWon: 18_370,
  highWon: 18_390,
  bornMs: T0 + 30_000,
  addedFromMs: T0 + 20_000,
  addedToMs: T0 + 20_000,
  qty: 7_000,
  peakQty: 7_000,
  levelMedianQty: 500,
  ...over,
});

const band = (over: Partial<FreshWallBand> = {}): FreshWallBand => ({ ...wall(), endedMs: null, ...over });

describe("FreshWallBook", () => {
  it("matches walls by side, prices, and birth within the tolerance", () => {
    expect(sameWall(band(), band({ bornMs: T0 + 30_000 + WALL_MATCH_TOLERANCE_MS }))).toBe(true);
    expect(sameWall(band(), band({ bornMs: T0 + 30_001 + WALL_MATCH_TOLERANCE_MS }))).toBe(false);
    expect(sameWall(band(), band({ side: "bid" }))).toBe(false);
    expect(sameWall(band(), band({ lowWon: 18_380 }))).toBe(false);
  });

  it("keeps live-only walls when a day is refetched and lets fetched spans replace matching ones", () => {
    const book = new FreshWallBook();
    book.applyChange({ recvMs: T0 + 30_000, kind: "appeared", wall: wall({ id: 9 }) });
    book.applyChange({ recvMs: T0 + 50_000, kind: "appeared", wall: wall({ id: 10, side: "bid", lowWon: 18_300, highWon: 18_300, bornMs: T0 + 50_000 }) });
    book.replaceDay("20261125", [{ wall: wall({ id: 1, bornMs: T0 + 29_000, qty: 5_000 }), endedMs: T0 + 80_000, points: [] }]);
    const bands = book.bands();
    expect(bands).toHaveLength(2);
    expect(bands[0]).toMatchObject({ side: "ask", qty: 5_000, endedMs: T0 + 80_000, bornMs: T0 + 29_000 });
    expect(bands[1]).toMatchObject({ side: "bid", lowWon: 18_300 });
  });

  it("updates quantity, keeps the larger peak and first birth, and closes on ended", () => {
    const book = new FreshWallBook();
    book.replaceDay("20261125", [{ wall: wall(), endedMs: null, points: [] }]);
    book.applyChange({ recvMs: T0 + 60_000, kind: "changed", wall: wall({ id: 4, bornMs: T0 + 33_000, qty: 3_000, peakQty: 3_000 }) });
    expect(book.bands()).toEqual([expect.objectContaining({ qty: 3_000, peakQty: 7_000, bornMs: T0 + 30_000, endedMs: null })]);
    book.applyChange({ recvMs: T0 + 90_000, kind: "ended", wall: wall({ id: 4, bornMs: T0 + 33_000, qty: 0, peakQty: 7_000 }) });
    expect(book.bands()).toEqual([expect.objectContaining({ qty: 0, endedMs: T0 + 90_000 })]);
    expect(book.liveAt(T0 + 60_000, T0 + 120_000)).toHaveLength(1);
    expect(book.liveAt(T0 + 120_000, T0 + 180_000)).toHaveLength(0);
    book.clear();
    expect(book.bands()).toEqual([]);
  });
});

describe("wall intensity", () => {
  it("measures absorb minutes against turnover and maps them to a bounded log opacity", () => {
    expect(absorbMinutes(band({ peakQty: 10_000, lowWon: 20_000, highWon: 20_000 }), 100_000_000)).toBe(2);
    expect(absorbMinutes(band(), 0)).toBeNull();
    expect(wallOpacity(0, 0.6)).toBe(MIN_WALL_OPACITY);
    expect(wallOpacity(30, 0.6)).toBeCloseTo(0.6);
    expect(wallOpacity(300, 0.6)).toBeCloseTo(0.6);
    expect(wallOpacity(2, 0.6)).toBeGreaterThan(wallOpacity(1, 0.6));
    expect(wallOpacity(null, 0.6)).toBeCloseTo((MIN_WALL_OPACITY + 0.6) / 2);
  });

  it("summarizes a wall with side, prices, peak quantity, and absorb minutes", () => {
    expect(formatWallSummary(band(), 4.25)).toBe("매도벽 18,370~18,390 +7,000 · 4.3분치");
    expect(formatWallSummary(band({ side: "bid", lowWon: 18_300, highWon: 18_300, peakQty: 40_000 }), 12.4)).toBe("매수벽 18,300 +4만 · 12분치");
    expect(formatWallSummary(band(), null)).toBe("매도벽 18,370~18,390 +7,000");
  });
});

describe("wallBarSpan", () => {
  const bars = [0, 1, 2, 3].map((m) => ({ t: (T0 / 1000 + m * 60) as UnixSeconds }));

  it("maps birth and end to the bars that contain them and runs open walls to the last bar", () => {
    expect(wallBarSpan(bars, band({ bornMs: T0 + 70_000, endedMs: T0 + 150_000 }))).toEqual({ start: 1, end: 2 });
    expect(wallBarSpan(bars, band({ bornMs: T0 + 70_000 }))).toEqual({ start: 1, end: 3 });
    expect(wallBarSpan(bars, band({ bornMs: T0 - 600_000, endedMs: T0 + 10_000 }))).toEqual({ start: 0, end: 0 });
    expect(wallBarSpan(bars, band({ bornMs: T0 - 600_000, endedMs: T0 - 60_000 }))).toBeNull();
    expect(wallBarSpan([], band())).toBeNull();
  });

  it("lists each KST date of the bars once", () => {
    const day2 = Date.parse("2026-11-26T09:00:00+09:00") / 1000;
    expect(barDates([...bars, { t: day2 as UnixSeconds }])).toEqual(["20261125", "20261126"]);
  });
});

describe("freshWall settings", () => {
  const spec = { kind: "freshWall", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 } as const;

  it("reads a saved spec and rejects out-of-range windows", () => {
    expect(readSpecShape(spec)).toEqual(spec);
    expect(readSpecShape({ ...spec, windowMin: 0 })).toBeNull();
    expect(readSpecShape({ ...spec, windowMin: 121 })).toBeNull();
    expect(readSpecShape({ ...spec, windowMin: 2.5 })).toBeNull();
    expect(readSpecShape({ ...spec, showAsk: "yes" })).toBeNull();
  });

  it("validates the window range and that one side stays visible", () => {
    expect(validateNonTechnicalSpec(spec)).toEqual({ ok: true });
    expect(validateNonTechnicalSpec({ ...spec, windowMin: 200 }).ok).toBe(false);
    expect(validateNonTechnicalSpec({ ...spec, showAsk: false, showBid: false }).ok).toBe(false);
  });
});
