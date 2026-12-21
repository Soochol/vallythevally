import type { MyLevelSummary } from "../../api/community";
import { mulberry32, round2, seedOf } from "./chatAvatar";

export const MAX_LEVEL = 50;
export const VOLUME_RING_BAR_COUNT = 40;

export type LevelTier = 1 | 2 | 3 | 4 | 5;

export interface VolumeRingBar {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly lit: boolean;
}

const TIER_BY_BUCKET: readonly LevelTier[] = [1, 2, 3, 4, 5];

const TIER_BAR_SCALES: Readonly<Record<LevelTier, number>> = {
  1: 1.1,
  2: 2.6,
  3: 4.4,
  4: 6.6,
  5: 9.2,
};

const RING_CENTER = 32;
const RING_INNER_RADIUS = 22.5;
const RING_SEED_XOR = 977;

export function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
}

export function levelTier(level: number): LevelTier {
  const clamped = clampLevel(level);
  return TIER_BY_BUCKET[Math.floor((clamped - 1) / 10)]!;
}

export function litBarCount(level: number): number {
  const clamped = clampLevel(level);
  return (((clamped - 1) % 10) + 1) * 4;
}

export function requiredScoreForLevel(level: number): number {
  if (level <= 1) return 0;
  return Math.ceil(((level - 1) * (level + 2)) / 4);
}

export function levelForScore(score: number): number {
  if (!Number.isFinite(score) || score <= 0) return 1;
  let level = 1;
  while (level < MAX_LEVEL && requiredScoreForLevel(level + 1) <= score) {
    level += 1;
  }
  return level;
}

export function buildVolumeRingBars(seedInput: string, level: number): readonly VolumeRingBar[] {
  const tier = levelTier(level);
  const lit = litBarCount(level);
  const scale = TIER_BAR_SCALES[tier];
  const rand = mulberry32(seedOf(seedInput) ^ RING_SEED_XOR);
  const bars: VolumeRingBar[] = [];
  for (let i = 0; i < VOLUME_RING_BAR_COUNT; i += 1) {
    const angle = (i / VOLUME_RING_BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
    const length = 0.9 + scale * (0.22 + 0.78 * rand());
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    bars.push({
      x1: round2(RING_CENTER + cos * RING_INNER_RADIUS),
      y1: round2(RING_CENTER + sin * RING_INNER_RADIUS),
      x2: round2(RING_CENTER + cos * (RING_INNER_RADIUS + length)),
      y2: round2(RING_CENTER + sin * (RING_INNER_RADIUS + length)),
      lit: i < lit,
    });
  }
  return bars;
}

export function levelProgressPercent(
  summary: Pick<MyLevelSummary, "level" | "score" | "currentLevelScore" | "nextLevelScore">,
): number {
  if (summary.level === null) return 0;
  if (summary.level >= MAX_LEVEL || summary.nextLevelScore === null) return 100;
  const span = Math.max(1, summary.nextLevelScore - summary.currentLevelScore);
  const ratio = ((summary.score - summary.currentLevelScore) / span) * 100;
  return Math.max(0, Math.min(100, ratio));
}
