import { useEffect } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { FeedEvent, FeedRequest } from "../api/socket";
import { lastOrderSoundAt } from "../features/order/orderSound";
import { activeTiers, isTradeHighlightSoundEnabled, type TradeHighlight } from "../features/trades/highlight";
import { EMPTY_SOUND_GATE, gateTradeSound, TRADE_SOUND_TONES, tradeSoundPreviewSteps, type SoundGate } from "../features/trades/tradeSound";
import { createTonePlayer, type TonePlayer } from "../lib/sound/tonePlayer";
import { marketSocket } from "./realtime";
import { useUiStore } from "./ui";

export interface TradeSoundSocket {
  onFeedTap(handler: (request: FeedRequest, event: FeedEvent, sub: string) => void): () => void;
  hasFeedSub(sub: string): boolean;
}

export interface TradeSoundHubDeps {
  readonly socket: TradeSoundSocket;
  readonly player: Pick<TonePlayer, "play" | "prime">;
  readonly getHighlight: () => TradeHighlight;
  readonly subscribeHighlight: (listener: () => void) => () => void;
  readonly lastOrderSoundAt: () => number;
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
  let gate: SoundGate = EMPTY_SOUND_GATE;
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

    const { gate: nextGate, cue } = gateTradeSound(
      { ...gate, lastOrderAt: deps.lastOrderSoundAt() },
      request.symbol,
      event.trades,
      nowMs(),
      activeTiers(highlight),
      highlight.soundFrom,
    );
    if (cue === null) return;

    if (deps.player.play(TRADE_SOUND_TONES[cue.side][cue.tier], { requireRunning: true })) {
      gate = nextGate;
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
    }
  };

  const unsubscribeHighlight = deps.subscribeHighlight(syncTap);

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

export const tradeSoundHub = createTradeSoundHub({
  socket: marketSocket,
  player: tradeSoundPlayer,
  getHighlight: () => useUiStore.getState().prefs.tradeHighlight,
  subscribeHighlight: (listener) =>
    useUiStore.subscribe((state, prev) => {
      if (state.prefs.tradeHighlight !== prev.prefs.tradeHighlight) listener();
    }),
  lastOrderSoundAt,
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

export function previewTradeSound(highlight: TradeHighlight): boolean {
  return tradeSoundPlayer.play(tradeSoundPreviewSteps(highlight.tiersWon.length, highlight.soundFrom));
}
