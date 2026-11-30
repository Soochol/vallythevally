import { MIN_WON_INPUT } from "../../lib/won";
import { amountWon, type TradeRow } from "./tape";

export type HighlightTier = 0 | 1 | 2 | 3;

export interface TradeHighlight {
  readonly enabled: boolean;
  readonly tiersWon: readonly number[];
  readonly soundFrom: HighlightTier;
}

export const MIN_TIER_WON = MIN_WON_INPUT;
export const MAX_TIERS = 3;
export const NO_TIERS: readonly number[] = Object.freeze([]);

const SMALL_TIERS: readonly number[] = Object.freeze([10_000_000, 30_000_000, 100_000_000]);
const BASE_TIERS: readonly number[] = Object.freeze([30_000_000, 100_000_000, 300_000_000]);
const LARGE_TIERS: readonly number[] = Object.freeze([100_000_000, 500_000_000, 1_000_000_000]);

export const HIGHLIGHT_PRESETS = Object.freeze([
  Object.freeze({ key: "small", label: "소형주", tiersWon: SMALL_TIERS }),
  Object.freeze({ key: "base", label: "기본", tiersWon: BASE_TIERS }),
  Object.freeze({ key: "large", label: "대형주", tiersWon: LARGE_TIERS }),
] as const);

export type HighlightPreset = (typeof HIGHLIGHT_PRESETS)[number];
export type HighlightPresetKey = HighlightPreset["key"];

export const DEFAULT_TRADE_HIGHLIGHT: TradeHighlight = Object.freeze({
  enabled: true,
  tiersWon: BASE_TIERS,
  soundFrom: 0,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isValidTierWon = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= MIN_TIER_WON;

export function isValidTiersWon(value: unknown): value is readonly number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TIERS) return false;
  let previous = 0;
  for (const tier of value) {
    if (!isValidTierWon(tier) || tier <= previous) return false;
    previous = tier;
  }
  return true;
}

export function clampSoundFrom(soundFrom: HighlightTier, tierCount: number): HighlightTier {
  const capped = Math.min(soundFrom, tierCount);
  if (capped >= 3) return 3;
  if (capped === 2) return 2;
  if (capped === 1) return 1;
  return 0;
}

function parseSoundFrom(value: unknown, tierCount: number): HighlightTier {
  if (value === 0 || value === 1 || value === 2 || value === 3) return clampSoundFrom(value, tierCount);
  return DEFAULT_TRADE_HIGHLIGHT.soundFrom;
}

export function parseTradeHighlight(raw: unknown): TradeHighlight {
  if (!isRecord(raw)) return DEFAULT_TRADE_HIGHLIGHT;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_TRADE_HIGHLIGHT.enabled;
  const tiersWon = isValidTiersWon(raw.tiersWon) ? [...raw.tiersWon] : DEFAULT_TRADE_HIGHLIGHT.tiersWon;
  const soundFrom = parseSoundFrom(raw.soundFrom, tiersWon.length);
  return { enabled, tiersWon, soundFrom };
}

export function highlightTier(
  trade: Pick<TradeRow, "price" | "quantity">,
  tiersWon: readonly number[],
): HighlightTier {
  const won = amountWon(trade);
  const first = tiersWon[0];
  if (first === undefined || !(won >= first)) return 0;
  const second = tiersWon[1];
  if (second === undefined || !(won >= second)) return 1;
  const third = tiersWon[2];
  if (third === undefined || !(won >= third)) return 2;
  return 3;
}

export function activeTiers(highlight: TradeHighlight): readonly number[] {
  return highlight.enabled ? highlight.tiersWon : NO_TIERS;
}

export function presetOf(tiersWon: readonly number[]): HighlightPresetKey | "custom" {
  const matched = HIGHLIGHT_PRESETS.find(
    (preset) => preset.tiersWon.length === tiersWon.length && preset.tiersWon.every((won, index) => won === tiersWon[index]),
  );
  return matched ? matched.key : "custom";
}

export function isTradeHighlightSoundEnabled(highlight: TradeHighlight): boolean {
  return highlight.enabled && highlight.soundFrom > 0;
}

export function sameTradeHighlight(a: TradeHighlight, b: TradeHighlight): boolean {
  return (
    a.enabled === b.enabled &&
    a.soundFrom === b.soundFrom &&
    a.tiersWon.length === b.tiersWon.length &&
    a.tiersWon.every((won, index) => won === b.tiersWon[index])
  );
}

export function formatTierWon(won: number): string {
  if (won >= 100_000_000) {
    const eok = won / 100_000_000;
    return `${Number.isInteger(eok) ? eok : Number(eok.toFixed(2))}억`;
  }
  if (won >= 10_000_000 && won % 10_000_000 === 0) return `${won / 10_000_000}천만`;
  return `${Math.round(won / 10_000).toLocaleString("ko-KR")}만`;
}

export function nextTierWon(tiersWon: readonly number[]): number {
  const last = tiersWon[tiersWon.length - 1] ?? BASE_TIERS[0]!;
  const fallback = BASE_TIERS[tiersWon.length] ?? last * 2;
  return fallback > last ? fallback : last * 2;
}
