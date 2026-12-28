import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { ChartBarsView } from "../../chart/chartTypes";
import { createBandSceneResolver, type WantedBandScene } from "./bandSceneResolver";
import { findDateIndices } from "./chartBridge";
import { EMPTY_BAND_SCENE } from "./similarBands";

vi.mock("./chartBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chartBridge")>();
  return { ...actual, findDateIndices: vi.fn(actual.findDateIndices) };
});

const SYMBOL = "005930";

function dailyBars(count: number, firstDate: string): Bar[] {
  const origin = Date.parse(`${firstDate}T09:00:00+09:00`);
  return Array.from({ length: count }, (_, i) => ({
    t: Math.floor((origin + i * 86_400_000) / 1000),
    o: 1,
    h: 2,
    l: 0,
    c: 1,
    v: 1,
  }));
}

const wanted: WantedBandScene = {
  symbol: SYMBOL,
  caseDates: { start: "2026-09-01", end: "2026-09-11" },
  refDates: { start: "2026-11-02", end: "2026-11-06" },
  suggestsRecent: false,
  afterFlowDays: 10,
};

function viewOf(bars: readonly Bar[], overrides: Partial<ChartBarsView> = {}): ChartBarsView {
  return { bars, hasOlderBars: true, symbol: SYMBOL, period: "D", ...overrides };
}

describe("band scene resolver", () => {
  it("places the case, the after-flow end and the reference selection on bar indices", () => {
    const resolve = createBandSceneResolver(wanted, EMPTY_BAND_SCENE);
    const scene = resolve(viewOf(dailyBars(200, "2026-06-01")));

    expect(scene.caseRange).toEqual({ startIdx: 92, endIdx: 102 });
    expect(scene.afterEndIdx).toBe(112);
    expect(scene.selection).toEqual({ range: { startIdx: 154, endIdx: 158 }, clamped: null, draft: false, suggested: false });
  });

  it("does not look dates up again while the bars stay as they were", () => {
    const resolve = createBandSceneResolver(wanted, EMPTY_BAND_SCENE);
    const view = viewOf(dailyBars(200, "2026-06-01"));
    const first = resolve(view);
    const lookups = vi.mocked(findDateIndices).mock.calls.length;

    for (let i = 0; i < 30; i += 1) expect(resolve(viewOf(view.bars))).toBe(first);

    expect(vi.mocked(findDateIndices).mock.calls.length).toBe(lookups);
  });

  it("looks the dates up once more when bars are appended or older bars finish loading", () => {
    const resolve = createBandSceneResolver(wanted, EMPTY_BAND_SCENE);
    const bars = dailyBars(200, "2026-06-01");
    const first = resolve(viewOf(bars));
    const lookups = vi.mocked(findDateIndices).mock.calls.length;

    bars.push(...dailyBars(1, "2026-12-18"));
    expect(resolve(viewOf(bars))).toBe(first);
    expect(vi.mocked(findDateIndices).mock.calls.length).toBe(lookups + 2);

    expect(resolve(viewOf(bars, { hasOlderBars: false }))).toBe(first);
    expect(vi.mocked(findDateIndices).mock.calls.length).toBe(lookups + 4);
  });

  it("moves every index when older bars are prepended", () => {
    const resolve = createBandSceneResolver(wanted, EMPTY_BAND_SCENE);
    const bars = dailyBars(200, "2026-06-01");
    resolve(viewOf(bars));

    const scene = resolve(viewOf([...dailyBars(10, "2026-05-22"), ...bars]));

    expect(scene.caseRange).toEqual({ startIdx: 102, endIdx: 112 });
    expect(scene.afterEndIdx).toBe(122);
    expect(scene.selection?.range).toEqual({ startIdx: 164, endIdx: 168 });
  });

  it("places bands on a chart of any period and leaves another symbol's chart empty", () => {
    const resolve = createBandSceneResolver(wanted, EMPTY_BAND_SCENE);
    const bars = dailyBars(200, "2026-06-01");

    expect(resolve(viewOf(bars, { period: "W" })).caseRange).not.toBeNull();
    expect(resolve(viewOf(bars, { symbol: "000660" }))).toBe(EMPTY_BAND_SCENE);
    expect(resolve(viewOf(bars, { period: null }))).toBe(EMPTY_BAND_SCENE);
  });

  it("keeps handing back the scene it was started with while the result is the same", () => {
    const first = createBandSceneResolver(wanted, EMPTY_BAND_SCENE)(viewOf(dailyBars(200, "2026-06-01")));
    const bars = dailyBars(200, "2026-06-01");

    expect(createBandSceneResolver(wanted, first)(viewOf(bars))).toBe(first);
  });
});
