import { describe, expect, test, vi } from "vitest";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { FeedEvent, FeedRequest } from "../feed/marketSocket";
import { DEFAULT_TRADE_HIGHLIGHT, type TradeHighlight } from "../layout/windows/tradeHighlight";
import { createTonePlayer, type ToneStep } from "../lib/sound/tonePlayer";
import { createTradeSoundHub, type TradeSoundSocket } from "./tradeSound";
import { TRADE_SOUND_MAX_BACKLOG_SEC, TRADE_SOUND_TONES } from "./tradeSoundGate";

const SAMSUNG = "005930" as SymbolCode;
const HYNIX = "000660" as SymbolCode;

type TapHandler = (request: FeedRequest, event: FeedEvent, sub: string) => void;

function createSyntheticSocket() {
  const taps = new Set<TapHandler>();
  const activeSubs = new Map<string, FeedRequest>();
  let attachCalls = 0;

  const socket: TradeSoundSocket = {
    onFeedTap(handler) {
      attachCalls += 1;
      taps.add(handler);
      return () => {
        taps.delete(handler);
      };
    },
    hasFeedSub(sub) {
      return activeSubs.has(sub);
    },
  };

  return {
    socket,
    get tapCount() {
      return taps.size;
    },
    get attachCalls() {
      return attachCalls;
    },
    addSub(sub: string, request: FeedRequest) {
      activeSubs.set(sub, request);
    },
    removeSub(sub: string) {
      activeSubs.delete(sub);
    },
    emitTrades(sub: string, trades: readonly FeedTrade[], seq = 1) {
      const request = activeSubs.get(sub);
      if (!request) return;
      const event: FeedEvent = { type: "feed_trades", sub, seq, trades: [...trades] };
      for (const tap of taps) tap(request, event, sub);
    },
  };
}

function createFakeAudio(initialState: AudioContextState) {
  let state = initialState;
  let resumeCalls = 0;
  let oscillatorCount = 0;
  const ctx = {
    get state() {
      return state;
    },
    currentTime: 1,
    destination: {},
    resume() {
      resumeCalls += 1;
      state = "running";
      return Promise.resolve();
    },
    createOscillator() {
      oscillatorCount += 1;
      return {
        type: "sine" as OscillatorType,
        frequency: { setValueAtTime() {} },
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
      };
    },
  };
  return {
    context: ctx as unknown as AudioContext,
    get resumeCalls() {
      return resumeCalls;
    },
    get oscillatorCount() {
      return oscillatorCount;
    },
    setState(next: AudioContextState) {
      state = next;
    },
  };
}

describe("체결 소리 전역 허브", () => {
  test("소리가 꺼져 있으면 tap을 걸지 않고, 켜고 끌 때만 붙였다 뗀다", () => {
    const net = createSyntheticSocket();
    const played: (readonly ToneStep[])[] = [];
    let highlight: TradeHighlight = DEFAULT_TRADE_HIGHLIGHT;
    const listeners = new Set<() => void>();
    const setHighlight = (next: TradeHighlight) => {
      highlight = next;
      for (const listener of listeners) listener();
    };

    const hub = createTradeSoundHub({
      socket: net.socket,
      player: {
        dropBacklog: vi.fn(),
        playSide: (side) => {
          played.push(TRADE_SOUND_TONES[side]);
          return true;
        },
      },
      getHighlight: () => highlight,
      subscribeHighlight: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      lastOrderSoundAt: () => Number.NEGATIVE_INFINITY,
      subscribeOrderSounds: () => () => {},
      nowMs: () => 1_700_000_000_000,
    });

    const unwatch = hub.watch(SAMSUNG);
    expect(net.tapCount).toBe(0);
    expect(net.attachCalls).toBe(0);

    setHighlight({ ...highlight, sound: true });
    expect(net.tapCount).toBe(1);
    expect(net.attachCalls).toBe(1);

    setHighlight({ ...highlight, enabled: false });
    expect(net.tapCount).toBe(0);

    setHighlight({ ...highlight, enabled: true, sound: true });
    expect(net.tapCount).toBe(1);

    unwatch();
    expect(net.tapCount).toBe(0);
    expect(played).toHaveLength(0);
    hub.dispose();
  });

  test("같은 종목의 trades 구독 3개가 같은 메시지를 흘려도 1번만 울리고 핀 구독 종료 시 다음 구독으로 넘긴다", () => {
    const net = createSyntheticSocket();
    const played: (readonly ToneStep[])[] = [];
    let now = 1_700_000_000_000;
    const highlight: TradeHighlight = { ...DEFAULT_TRADE_HIGHLIGHT, sound: true };

    const hub = createTradeSoundHub({
      socket: net.socket,
      player: {
        dropBacklog: vi.fn(),
        playSide: (side) => {
          played.push(TRADE_SOUND_TONES[side]);
          return true;
        },
      },
      getHighlight: () => highlight,
      subscribeHighlight: () => () => {},
      lastOrderSoundAt: () => Number.NEGATIVE_INFINITY,
      subscribeOrderSounds: () => () => {},
      nowMs: () => now,
    });

    const unBook = hub.watch(SAMSUNG);
    const unOrder = hub.watch(SAMSUNG);
    const unTrades = hub.watch(SAMSUNG);

    net.addSub("sub-book", { symbol: SAMSUNG, kind: "trades" });
    net.addSub("sub-order", { symbol: SAMSUNG, kind: "trades" });
    net.addSub("sub-trades", { symbol: SAMSUNG, kind: "trades" });

    const firstBatch: FeedTrade[] = [{ t: now / 1_000, price: 100_000, qty: 1_500, venue: "krx", strength: 110 }];
    net.emitTrades("sub-book", firstBatch, 1);
    net.emitTrades("sub-order", firstBatch, 1);
    net.emitTrades("sub-trades", firstBatch, 1);
    expect(played).toHaveLength(1);

    net.removeSub("sub-book");
    unBook();
    now += 2_000;

    const secondBatch: FeedTrade[] = [{ t: now / 1_000, price: 100_000, qty: -3_500, venue: "krx", strength: 90 }];
    net.emitTrades("sub-order", secondBatch, 2);
    net.emitTrades("sub-trades", secondBatch, 2);
    expect(played).toHaveLength(2);

    unOrder();
    unTrades();
    hub.dispose();
  });

  test("차트 구독만 있거나 등록 해제된 종목은 0번 울리고, suspended AudioContext에서는 재생·예외가 없다", () => {
    const net = createSyntheticSocket();
    const audio = createFakeAudio("suspended");
    let now = 1_700_000_000_000;
    const player = createTonePlayer(() => audio.context, () => now);
    const highlight: TradeHighlight = { ...DEFAULT_TRADE_HIGHLIGHT, sound: true };

    const hub = createTradeSoundHub({
      socket: net.socket,
      player: {
        dropBacklog: player.dropBacklog,
        playSide: (side) => player.play(TRADE_SOUND_TONES[side], { requireRunning: true, maxBacklogSec: TRADE_SOUND_MAX_BACKLOG_SEC }),
      },
      getHighlight: () => highlight,
      subscribeHighlight: () => () => {},
      lastOrderSoundAt: () => Number.NEGATIVE_INFINITY,
      subscribeOrderSounds: () => () => {},
      nowMs: () => now,
    });

    const unSamsung = hub.watch(SAMSUNG);
    net.addSub("sub-samsung", { symbol: SAMSUNG, kind: "trades" });
    net.addSub("sub-hynix-chart", { symbol: HYNIX, kind: "trades" });

    const bigTrade: FeedTrade[] = [{ t: now / 1_000, price: 100_000, qty: 3_000, venue: "krx", strength: 120 }];
    expect(() => net.emitTrades("sub-samsung", bigTrade, 1)).not.toThrow();
    expect(audio.oscillatorCount).toBe(0);
    expect(audio.resumeCalls).toBe(0);

    audio.setState("running");
    net.emitTrades("sub-hynix-chart", bigTrade, 2);
    expect(audio.oscillatorCount).toBe(0);

    net.emitTrades("sub-samsung", bigTrade, 3);
    expect(audio.oscillatorCount).toBe(1);

    unSamsung();
    now += 2_000;
    net.emitTrades("sub-samsung", [{ t: now / 1_000, price: 100_000, qty: 3_000, venue: "krx", strength: 120 }], 4);
    expect(audio.oscillatorCount).toBe(1);
    hub.dispose();
  });

  test("같은 종목에 잇따라 온 큰 체결은 건마다 울리고, 주문 소리가 나면 밀린 체결 소리를 버린다", () => {
    const net = createSyntheticSocket();
    const played: (readonly ToneStep[])[] = [];
    const dropBacklog = vi.fn();
    const orderSoundListeners = new Set<() => void>();
    const now = 1_700_000_000_000;

    const hub = createTradeSoundHub({
      socket: net.socket,
      player: {
        dropBacklog,
        playSide: (side) => {
          played.push(TRADE_SOUND_TONES[side]);
          return true;
        },
      },
      getHighlight: () => ({ ...DEFAULT_TRADE_HIGHLIGHT, sound: true }),
      subscribeHighlight: () => () => {},
      lastOrderSoundAt: () => Number.NEGATIVE_INFINITY,
      subscribeOrderSounds: (listener) => {
        orderSoundListeners.add(listener);
        return () => orderSoundListeners.delete(listener);
      },
      nowMs: () => now,
    });

    const unwatch = hub.watch(SAMSUNG);
    net.addSub("sub-trades", { symbol: SAMSUNG, kind: "trades" });
    const bigTrade = (qty: number): FeedTrade => ({ t: now / 1_000, price: 100_000, qty, venue: "krx", strength: 110 });
    net.emitTrades("sub-trades", [bigTrade(300), bigTrade(-300)], 1);
    net.emitTrades("sub-trades", [bigTrade(300)], 2);
    expect(played).toEqual([TRADE_SOUND_TONES.buy, TRADE_SOUND_TONES.sell, TRADE_SOUND_TONES.buy]);

    expect(dropBacklog).not.toHaveBeenCalled();
    for (const listener of orderSoundListeners) listener();
    expect(dropBacklog).toHaveBeenCalledTimes(1);

    unwatch();
    hub.dispose();
    expect(orderSoundListeners.size).toBe(0);
  });
});
