import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ToneStep } from "../../lib/sound/tonePlayer";
import { isTradeHighlighted } from "../../layout/windows/tradeHighlight";

export type TradeSoundSide = "buy" | "sell";

export interface TradeSoundCue {
  readonly symbol: SymbolCode;
  readonly side: TradeSoundSide;
  readonly amountWon: number;
}

export interface SoundGate {
  readonly lastAt: number;
  readonly lastOrderAt: number;
  readonly bySymbol: ReadonlyMap<SymbolCode, number>;
}

export const GLOBAL_MIN_GAP_MS = 250;
export const SYMBOL_COOLDOWN_MS = 1_500;
export const ORDER_SOUND_PRIORITY_MS = 300;
export const MAX_TRADE_AGE_MS = 5_000;

const BUY_FREQ_HZ = 1_319;
const SELL_FREQ_HZ = 587;
const BLIP_DURATION_SEC = 0.045;
const BLIP_GAIN = 0.08;
const PREVIEW_GAP_SEC = 0.25;

function buildBlip(frequency: number): readonly ToneStep[] {
  return Object.freeze([
    Object.freeze({
      frequency,
      delaySec: 0,
      durationSec: BLIP_DURATION_SEC,
      gain: BLIP_GAIN,
      type: "sine" as const,
    }),
  ]);
}

export const TRADE_SOUND_TONES: Readonly<Record<TradeSoundSide, readonly ToneStep[]>> = Object.freeze({
  buy: buildBlip(BUY_FREQ_HZ),
  sell: buildBlip(SELL_FREQ_HZ),
});

export const EMPTY_SOUND_GATE: SoundGate = Object.freeze({
  lastAt: Number.NEGATIVE_INFINITY,
  lastOrderAt: Number.NEGATIVE_INFINITY,
  bySymbol: new Map<SymbolCode, number>(),
});

export function gateTradeSound(
  gate: SoundGate,
  symbol: SymbolCode,
  trades: readonly FeedTrade[],
  nowMs: number,
  thresholdWon: number | null,
  soundEnabled: boolean,
): { readonly gate: SoundGate; readonly cue: TradeSoundCue | null } {
  if (!soundEnabled || thresholdWon === null || trades.length === 0) {
    return { gate, cue: null };
  }
  if (nowMs - gate.lastOrderAt < ORDER_SOUND_PRIORITY_MS) {
    return { gate, cue: null };
  }
  if (nowMs - gate.lastAt < GLOBAL_MIN_GAP_MS) {
    return { gate, cue: null };
  }

  let best: { readonly side: TradeSoundSide; readonly amountWon: number } | null = null;
  for (const trade of trades) {
    if (trade.qty === 0) continue;
    if (nowMs - trade.t * 1_000 > MAX_TRADE_AGE_MS) continue;
    const quantity = Math.abs(trade.qty);
    const amountWon = trade.price * quantity;
    if (!isTradeHighlighted({ price: trade.price, quantity }, thresholdWon)) continue;
    if (best === null || amountWon > best.amountWon) {
      best = { side: trade.qty > 0 ? "buy" : "sell", amountWon };
    }
  }
  if (best === null) {
    return { gate, cue: null };
  }

  const previousAt = gate.bySymbol.get(symbol);
  if (previousAt !== undefined && nowMs - previousAt < SYMBOL_COOLDOWN_MS) {
    return { gate, cue: null };
  }

  const bySymbol = new Map<SymbolCode, number>();
  for (const [key, at] of gate.bySymbol) {
    if (nowMs - at < SYMBOL_COOLDOWN_MS) bySymbol.set(key, at);
  }
  bySymbol.set(symbol, nowMs);

  return {
    gate: { lastAt: nowMs, lastOrderAt: gate.lastOrderAt, bySymbol },
    cue: { symbol, side: best.side, amountWon: best.amountWon },
  };
}

export function tradeSoundPreviewSteps(): readonly ToneStep[] {
  const buy = TRADE_SOUND_TONES.buy;
  const sell = TRADE_SOUND_TONES.sell;
  const sellOffsetSec = BLIP_DURATION_SEC + PREVIEW_GAP_SEC;
  return [
    ...buy,
    ...sell.map((step) => ({ ...step, delaySec: sellOffsetSec + step.delaySec })),
  ];
}
