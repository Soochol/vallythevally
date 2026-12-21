import { describe, expect, it } from "vitest";
import {
  buildVolumeRingBars,
  levelForScore,
  levelProgressPercent,
  levelTier,
  litBarCount,
  MAX_LEVEL,
  requiredScoreForLevel,
  VOLUME_RING_BAR_COUNT,
} from "./levelModel";

function barLength(bar: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }): number {
  return Math.hypot(bar.x2 - bar.x1, bar.y2 - bar.y1);
}

describe("levelModel", () => {
  it("maps levels 7, 16, 28, 37, 50 to tiers 1..5 and exact lit bar counts with strictly increasing ring lengths", () => {
    const cases = [
      { level: 7, tier: 1, lit: 28 },
      { level: 16, tier: 2, lit: 24 },
      { level: 28, tier: 3, lit: 32 },
      { level: 37, tier: 4, lit: 28 },
      { level: 50, tier: 5, lit: 40 },
    ] as const;

    const avgLengths: number[] = [];
    const maxLengths: number[] = [];

    for (const item of cases) {
      expect(levelTier(item.level)).toBe(item.tier);
      expect(litBarCount(item.level)).toBe(item.lit);
      const bars = buildVolumeRingBars("acct-ring-seed", item.level);
      expect(bars).toHaveLength(VOLUME_RING_BAR_COUNT);
      expect(bars.filter((bar) => bar.lit)).toHaveLength(item.lit);
      expect(bars.slice(0, item.lit).every((bar) => bar.lit)).toBe(true);
      expect(bars.slice(item.lit).every((bar) => !bar.lit)).toBe(true);

      const lengths = bars.map(barLength);
      avgLengths.push(lengths.reduce((acc, value) => acc + value, 0) / lengths.length);
      maxLengths.push(Math.max(...lengths));
    }

    for (let i = 0; i < avgLengths.length - 1; i += 1) {
      expect(avgLengths[i + 1]!).toBeGreaterThan(avgLengths[i]!);
      expect(maxLengths[i + 1]!).toBeGreaterThan(maxLengths[i]!);
    }
  });

  it("produces deterministic bars for the same seed and clamps out-of-range levels", () => {
    const first = buildVolumeRingBars("acct-deterministic", 25);
    const second = buildVolumeRingBars("acct-deterministic", 25);
    expect(first).toEqual(second);

    expect(levelTier(0)).toBe(1);
    expect(levelTier(99)).toBe(5);
    expect(litBarCount(1)).toBe(4);
    expect(litBarCount(10)).toBe(40);
    expect(litBarCount(MAX_LEVEL)).toBe(40);
  });

  it("matches exact score milestones for levels 10, 20, 30, 40, and 50", () => {
    expect(requiredScoreForLevel(1)).toBe(0);
    expect(requiredScoreForLevel(10)).toBe(27);
    expect(requiredScoreForLevel(20)).toBe(105);
    expect(requiredScoreForLevel(30)).toBe(232);
    expect(requiredScoreForLevel(40)).toBe(410);
    expect(requiredScoreForLevel(50)).toBe(637);

    expect(levelForScore(0)).toBe(1);
    expect(levelForScore(26)).toBe(9);
    expect(levelForScore(27)).toBe(10);
    expect(levelForScore(104)).toBe(19);
    expect(levelForScore(105)).toBe(20);
    expect(levelForScore(231)).toBe(29);
    expect(levelForScore(232)).toBe(30);
    expect(levelForScore(409)).toBe(39);
    expect(levelForScore(410)).toBe(40);
    expect(levelForScore(636)).toBe(49);
    expect(levelForScore(637)).toBe(50);
    expect(levelForScore(9999)).toBe(50);
  });

  it("computes progress percent for regular levels and max level", () => {
    expect(
      levelProgressPercent({ level: 10, score: 30, currentLevelScore: 27, nextLevelScore: 33 }),
    ).toBe(50);
    expect(
      levelProgressPercent({ level: 50, score: 700, currentLevelScore: 637, nextLevelScore: null }),
    ).toBe(100);
    expect(
      levelProgressPercent({ level: null, score: 0, currentLevelScore: 0, nextLevelScore: null }),
    ).toBe(0);
  });
});
