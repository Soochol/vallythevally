import { useEffect } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { FeedEvent, FeedRequest } from "../feed/marketSocket";
import { lastOrderSoundAt, subscribeOrderSounds } from "./orderSound";
import { activeThresholdWon, isTradeHighlightSoundEnabled, type TradeHighlight } from "../layout/windows/tradeHighlight";
import type { SoundEvent } from "../persist/soundPrefs";
import { playEventSound } from "./eventSound";
import { audibleTradeSides, TRADE_SOUND_MAX_BACKLOG_SEC, TRADE_SOUND_TONES, type TradeSoundSide } from "./tradeSoundGate";
import { createTonePlayer, type TonePlayer, type TonePlayOptions } from "../lib/sound/tonePlayer";
import { marketSocket } from "./realtime";
import { useUiStore } from "./ui";

export interface TradeSoundSocket {
  onFeedTap(handler: (request: FeedRequest, event: FeedEvent, sub: string) => void): () => void;
  hasFeedSub(sub: string): boolean;
}

export interface TradeSoundHubDeps {
  readonly socket: TradeSoundSocket;
  readonly player: Pick<TonePlayer, "dropBacklog"> & { playSide(side: TradeSoundSide): boolean };
  readonly getHighlight: () => TradeHighlight;
  readonly subscribeHighlight: (listener: () => void) => () => void;
  readonly lastOrderSoundAt: () => number;
  readonly subscribeOrderSounds: (listener: () => void) => () => void;
  readonly nowMs?: () => number;
}

export interface TradeSoundHub {
  watch(symbol: SymbolCode): () => void;
  dispose(): void;
}

export function createTradeSoundHub(deps: TradeSoundHubDeps): TradeSoundHub {
  const nowMs = deps.nowMs ?? Date.now;
  const counts = new Map<SymbolCode, number>();
  const pinned = new Map<SymbolCode, string>();
  let detachTap: (() => void) | null = null;
  let disposed = false;

  const onFeedTap = (request: FeedRequest, event: FeedEvent, sub: string) => {
    if (request.kind !== "trades" || event.type !== "feed_trades") return;
    if ((counts.get(request.symbol) ?? 0) <= 0) return;

    const highlight = deps.getHighlight();
    if (!isTradeHighlightSoundEnabled(highlight)) return;

    let currentPin = pinned.get(request.symbol);
    if (currentPin !== undefined && !deps.socket.hasFeedSub(currentPin)) {
      pinned.delete(request.symbol);
      currentPin = undefined;
    }
    if (currentPin === undefined) {
      pinned.set(request.symbol, sub);
      currentPin = sub;
    }
    if (currentPin !== sub) return;

    for (const side of audibleTradeSides(event.trades, nowMs(), activeThresholdWon(highlight), deps.lastOrderSoundAt())) {
      if (!deps.player.playSide(side)) return;
    }
  };

  const syncTap = () => {
    const shouldListen = !disposed && counts.size > 0 && isTradeHighlightSoundEnabled(deps.getHighlight());
    if (shouldListen && detachTap === null) {
      detachTap = deps.socket.onFeedTap(onFeedTap);
      return;
    }
    if (!shouldListen && detachTap !== null) {
      detachTap();
      detachTap = null;
      pinned.clear();
      deps.player.dropBacklog();
    }
  };

  const unsubscribeHighlight = deps.subscribeHighlight(syncTap);
  const unsubscribeOrderSounds = deps.subscribeOrderSounds(() => deps.player.dropBacklog());

  return {
    watch(symbol: SymbolCode): () => void {
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
      syncTap();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const next = (counts.get(symbol) ?? 0) - 1;
        if (next <= 0) {
          counts.delete(symbol);
          pinned.delete(symbol);
        } else {
          counts.set(symbol, next);
        }
        syncTap();
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribeHighlight();
      unsubscribeOrderSounds();
      if (detachTap !== null) {
        detachTap();
        detachTap = null;
      }
      counts.clear();
      pinned.clear();
    },
  };
}

const tradeSoundPlayer = createTonePlayer();
const EVENT_OF_SIDE = { buy: "big-buy", sell: "big-sell" } as const satisfies Record<TradeSoundSide, SoundEvent>;

const playTradeSide = (side: TradeSoundSide, options?: TonePlayOptions): boolean => playEventSound(tradeSoundPlayer, EVENT_OF_SIDE[side], TRADE_SOUND_TONES[side], options);

export const tradeSoundHub = createTradeSoundHub({
  socket: marketSocket,
  player: {
    dropBacklog: () => tradeSoundPlayer.dropBacklog(),
    playSide: (side) => playTradeSide(side, { requireRunning: true, maxBacklogSec: TRADE_SOUND_MAX_BACKLOG_SEC }),
  },
  getHighlight: () => useUiStore.getState().prefs.tradeHighlight,
  subscribeHighlight: (listener) =>
    useUiStore.subscribe((state, prev) => {
      if (state.prefs.tradeHighlight !== prev.prefs.tradeHighlight) listener();
    }),
  lastOrderSoundAt,
  subscribeOrderSounds,
});

export function useTradeSoundWatch(code: SymbolCode, live: boolean): void {
  useEffect(() => {
    if (!live) return;
    return tradeSoundHub.watch(code);
  }, [code, live]);
}

export function primeTradeSound(): void {
  tradeSoundPlayer.prime();
}

const PREVIEW_SELL_AFTER_MS = 295;

export function previewTradeSound(): void {
  playTradeSide("buy");
  setTimeout(() => playTradeSide("sell"), PREVIEW_SELL_AFTER_MS);
}
