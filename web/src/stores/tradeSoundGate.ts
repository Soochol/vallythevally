import type { FeedTrade } from "../api/generated/FeedTrade";
import type { ToneStep } from "../lib/sound/tonePlayer";
import { isTradeHighlighted } from "../layout/windows/tradeHighlight";

export type TradeSoundSide = "buy" | "sell";

export const ORDER_SOUND_PRIORITY_MS = 300;
export const MAX_TRADE_AGE_MS = 5_000;
export const TRADE_SOUND_MAX_BACKLOG_SEC = 1;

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

export function audibleTradeSides(
  trades: readonly FeedTrade[],
  nowMs: number,
  thresholdWon: number | null,
  lastOrderSoundAt: number,
): readonly TradeSoundSide[] {
  if (nowMs - lastOrderSoundAt < ORDER_SOUND_PRIORITY_MS) return [];
  return trades
    .filter(
      (trade) =>
        trade.qty !== 0 &&
        nowMs - trade.t * 1_000 <= MAX_TRADE_AGE_MS &&
        isTradeHighlighted({ price: trade.price, quantity: Math.abs(trade.qty) }, thresholdWon),
    )
    .map((trade) => (trade.qty > 0 ? "buy" : "sell"));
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
