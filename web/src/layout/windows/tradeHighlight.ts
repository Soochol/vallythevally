import { MIN_WON_INPUT } from "../../lib/won";
import { amountWon, type TradeRow } from "../../feed/tradeTape";

export interface TradeHighlight {
  readonly enabled: boolean;
  readonly thresholdWon: number;
  readonly sound: boolean;
}

export const MIN_THRESHOLD_WON = MIN_WON_INPUT;

const SMALL_THRESHOLD_WON = 10_000_000;
const BASE_THRESHOLD_WON = 30_000_000;
const LARGE_THRESHOLD_WON = 100_000_000;
const LEGACY_MAX_TIERS = 3;

export const HIGHLIGHT_PRESETS = Object.freeze([
  Object.freeze({ key: "small", label: "소형주", shortLabel: "1천만", thresholdWon: SMALL_THRESHOLD_WON }),
  Object.freeze({ key: "base", label: "기본", shortLabel: "3천만", thresholdWon: BASE_THRESHOLD_WON }),
  Object.freeze({ key: "large", label: "대형주", shortLabel: "1억", thresholdWon: LARGE_THRESHOLD_WON }),
] as const);

export type HighlightPreset = (typeof HIGHLIGHT_PRESETS)[number];
export type HighlightPresetKey = HighlightPreset["key"];

export const DEFAULT_TRADE_HIGHLIGHT: TradeHighlight = Object.freeze({
  enabled: true,
  thresholdWon: BASE_THRESHOLD_WON,
  sound: false,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isValidThresholdWon = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= MIN_THRESHOLD_WON;

function parseLegacyTiersFirstWon(value: unknown): number | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > LEGACY_MAX_TIERS) return null;
  let first: number | null = null;
  let previous = 0;
  for (const tier of value) {
    if (!isValidThresholdWon(tier) || tier <= previous) return null;
    if (first === null) first = tier;
    previous = tier;
  }
  return first;
}

function parseThresholdWon(raw: Record<string, unknown>): number {
  if (raw.thresholdWon !== undefined) {
    return isValidThresholdWon(raw.thresholdWon) ? raw.thresholdWon : DEFAULT_TRADE_HIGHLIGHT.thresholdWon;
  }
  const migrated = parseLegacyTiersFirstWon(raw.tiersWon);
  return migrated ?? DEFAULT_TRADE_HIGHLIGHT.thresholdWon;
}

function parseSound(raw: Record<string, unknown>): boolean {
  if (raw.sound !== undefined) {
    return typeof raw.sound === "boolean" ? raw.sound : DEFAULT_TRADE_HIGHLIGHT.sound;
  }
  if (raw.soundFrom === 0) return false;
  if (raw.soundFrom === 1 || raw.soundFrom === 2 || raw.soundFrom === 3) return true;
  return DEFAULT_TRADE_HIGHLIGHT.sound;
}

export function parseTradeHighlight(raw: unknown): TradeHighlight {
  if (!isRecord(raw)) return DEFAULT_TRADE_HIGHLIGHT;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_TRADE_HIGHLIGHT.enabled;
  const thresholdWon = parseThresholdWon(raw);
  const sound = parseSound(raw);
  return { enabled, thresholdWon, sound };
}

export function isTradeHighlighted(
  trade: Pick<TradeRow, "price" | "quantity">,
  thresholdWon: number | null,
): boolean {
  return thresholdWon !== null && amountWon(trade) >= thresholdWon;
}

export function activeThresholdWon(highlight: TradeHighlight): number | null {
  return highlight.enabled ? highlight.thresholdWon : null;
}

export function presetOf(thresholdWon: number): HighlightPresetKey | "custom" {
  const matched = HIGHLIGHT_PRESETS.find((preset) => preset.thresholdWon === thresholdWon);
  return matched ? matched.key : "custom";
}

export function isTradeHighlightSoundEnabled(highlight: TradeHighlight): boolean {
  return highlight.enabled && highlight.sound;
}

export function sameTradeHighlight(a: TradeHighlight, b: TradeHighlight): boolean {
  return a.enabled === b.enabled && a.thresholdWon === b.thresholdWon && a.sound === b.sound;
}

export function formatThresholdWon(won: number): string {
  if (won >= 100_000_000) {
    const eok = won / 100_000_000;
    return `${Number.isInteger(eok) ? eok : Number(eok.toFixed(2))}억`;
  }
  if (won >= 10_000_000 && won % 10_000_000 === 0) return `${won / 10_000_000}천만`;
  return `${Math.round(won / 10_000).toLocaleString("ko-KR")}만`;
}
