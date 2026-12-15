export const WHALE_THRESHOLDS = Object.freeze([
  Object.freeze({ minWon: 10_000_000, label: "1천만원" }),
  Object.freeze({ minWon: 30_000_000, label: "3천만원" }),
  Object.freeze({ minWon: 50_000_000, label: "5천만원" }),
  Object.freeze({ minWon: 100_000_000, label: "1억" }),
  Object.freeze({ minWon: 300_000_000, label: "3억" }),
  Object.freeze({ minWon: 500_000_000, label: "5억" }),
] as const);

export type WhaleMinWon = (typeof WHALE_THRESHOLDS)[number]["minWon"];

export const RECORDED_WHALE_MIN_WON: WhaleMinWon = 10_000_000;

export const DEFAULT_WHALE_MIN_WON: WhaleMinWon = 50_000_000;

export const isWhaleMinWon = (value: unknown): value is WhaleMinWon => WHALE_THRESHOLDS.some(({ minWon }) => minWon === value);

export const whaleThresholdLabel = (minWon: WhaleMinWon): string => WHALE_THRESHOLDS.find((threshold) => threshold.minWon === minWon)!.label;
