import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ToneStep } from "../../lib/sound/tonePlayer";
import { clampSoundFrom, highlightTier, type HighlightTier } from "./highlight";

export type TradeSoundSide = "buy" | "sell";
export type TradeSoundTier = 1 | 2 | 3;

export interface TradeSoundCue {
  readonly symbol: SymbolCode;
  readonly side: TradeSoundSide;
  readonly tier: TradeSoundTier;
  readonly amountWon: number;
}

export interface SymbolCooldown {
  readonly at: number;
  readonly tier: TradeSoundTier;
}

export interface SoundGate {
  readonly lastAt: number;
  readonly lastOrderAt: number;
  readonly bySymbol: ReadonlyMap<SymbolCode, SymbolCooldown>;
}

export const GLOBAL_MIN_GAP_MS = 250;
export const SYMBOL_COOLDOWN_MS = 1_500;
export const ORDER_SOUND_PRIORITY_MS = 300;
export const MAX_TRADE_AGE_MS = 5_000;

const BUY_FREQ_HZ = 1_319;
const SELL_FREQ_HZ = 587;
const BLIP_DURATION_SEC = 0.045;
const BLIP_SPACING_SEC = 0.07;
const PREVIEW_GAP_SEC = 0.25;

const TIER_GAIN: Readonly<Record<TradeSoundTier, number>> = Object.freeze({
  1: 0.06,
  2: 0.08,
  3: 0.10,
});

function buildBlips(frequency: number, tier: TradeSoundTier): readonly ToneStep[] {
  const gain = TIER_GAIN[tier];
  const steps: ToneStep[] = [];
  for (let index = 0; index < tier; index += 1) {
    steps.push(
      Object.freeze({
        frequency,
        delaySec: index * BLIP_SPACING_SEC,
        durationSec: BLIP_DURATION_SEC,
        gain,
        type: "sine" as const,
      }),
    );
  }
  return Object.freeze(steps);
}

export const TRADE_SOUND_TONES: Readonly<Record<TradeSoundSide, Readonly<Record<TradeSoundTier, readonly ToneStep[]>>>> =
  Object.freeze({
    buy: Object.freeze({
      1: buildBlips(BUY_FREQ_HZ, 1),
      2: buildBlips(BUY_FREQ_HZ, 2),
      3: buildBlips(BUY_FREQ_HZ, 3),
    }),
    sell: Object.freeze({
      1: buildBlips(SELL_FREQ_HZ, 1),
      2: buildBlips(SELL_FREQ_HZ, 2),
      3: buildBlips(SELL_FREQ_HZ, 3),
    }),
  });

export const EMPTY_SOUND_GATE: SoundGate = Object.freeze({
  lastAt: Number.NEGATIVE_INFINITY,
  lastOrderAt: Number.NEGATIVE_INFINITY,
  bySymbol: new Map<SymbolCode, SymbolCooldown>(),
});

export function gateTradeSound(
  gate: SoundGate,
  symbol: SymbolCode,
  trades: readonly FeedTrade[],
  nowMs: number,
  tiersWon: readonly number[],
  soundFrom: HighlightTier,
): { readonly gate: SoundGate; readonly cue: TradeSoundCue | null } {
  const effectiveSoundFrom = clampSoundFrom(soundFrom, tiersWon.length);
  if (effectiveSoundFrom === 0 || tiersWon.length === 0 || trades.length === 0) {
    return { gate, cue: null };
  }
  if (nowMs - gate.lastOrderAt < ORDER_SOUND_PRIORITY_MS) {
    return { gate, cue: null };
  }
  if (nowMs - gate.lastAt < GLOBAL_MIN_GAP_MS) {
    return { gate, cue: null };
  }

  let best: { readonly side: TradeSoundSide; readonly tier: TradeSoundTier; readonly amountWon: number } | null = null;
  for (const trade of trades) {
    if (trade.qty === 0) continue;
    if (nowMs - trade.t * 1_000 > MAX_TRADE_AGE_MS) continue;
    const quantity = Math.abs(trade.qty);
    const amountWon = trade.price * quantity;
    const tier = highlightTier({ price: trade.price, quantity }, tiersWon);
    if (tier === 0 || tier < effectiveSoundFrom) continue;
    if (best === null || amountWon > best.amountWon) {
      best = { side: trade.qty > 0 ? "buy" : "sell", tier, amountWon };
    }
  }
  if (best === null) {
    return { gate, cue: null };
  }

  const previous = gate.bySymbol.get(symbol);
  if (previous !== undefined && nowMs - previous.at < SYMBOL_COOLDOWN_MS && best.tier <= previous.tier) {
    return { gate, cue: null };
  }

  const bySymbol = new Map<SymbolCode, SymbolCooldown>();
  for (const [key, entry] of gate.bySymbol) {
    if (nowMs - entry.at < SYMBOL_COOLDOWN_MS) bySymbol.set(key, entry);
  }
  bySymbol.set(symbol, { at: nowMs, tier: best.tier });

  return {
    gate: { lastAt: nowMs, lastOrderAt: gate.lastOrderAt, bySymbol },
    cue: { symbol, side: best.side, tier: best.tier, amountWon: best.amountWon },
  };
}

export function tradeSoundPreviewSteps(tierCount: number, soundFrom: HighlightTier): readonly ToneStep[] {
  const maxTier = Math.min(Math.max(tierCount, 1), 3);
  const startTier = soundFrom === 0 ? 1 : Math.min(soundFrom, maxTier);
  const steps: ToneStep[] = [];
  let offsetSec = 0;
  for (const side of ["buy", "sell"] as const) {
    for (let tier = startTier; tier <= maxTier; tier += 1) {
      const blips = TRADE_SOUND_TONES[side][tier as TradeSoundTier];
      for (const blip of blips) {
        steps.push({ ...blip, delaySec: offsetSec + blip.delaySec });
      }
      offsetSec += tier * BLIP_SPACING_SEC + PREVIEW_GAP_SEC;
    }
  }
  return steps;
}
