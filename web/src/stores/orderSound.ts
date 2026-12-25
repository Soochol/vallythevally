import type { QueryClient } from "@tanstack/react-query";
import type { KstDate } from "../api/generated/KstDate";
import type { OrderSide } from "../api/generated/OrderSide";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutions } from "../api/generated/TradingExecutions";
import type { TradingFillNotice } from "../api/generated/TradingFillNotice";
import { type HapticKind, vibrateFor } from "../lib/haptics";
import { speak } from "../lib/sound/speech";
import { createTonePlayer, installSoundPrimer, type TonePlayer, type ToneStep } from "../lib/sound/tonePlayer";
import { playEventSound, soundGainOf, speaksEvent } from "./eventSound";
import { acceptedSentence, createFillSpeech } from "./fillSpeech";
import { useUiStore } from "./ui";

export type { ToneStep };

export type OrderSoundKind = "buy-accepted" | "sell-accepted" | "filled";

export const ORDER_SOUND_TONES: Readonly<Record<OrderSoundKind, readonly ToneStep[]>> = {
  "buy-accepted": [
    { frequency: 880, delaySec: 0, durationSec: 0.08, gain: 0.14, type: "triangle" },
    { frequency: 1174.66, delaySec: 0.075, durationSec: 0.11, gain: 0.16, type: "triangle" },
  ],
  "sell-accepted": [
    { frequency: 659.25, delaySec: 0, durationSec: 0.08, gain: 0.14, type: "triangle" },
    { frequency: 493.88, delaySec: 0.075, durationSec: 0.11, gain: 0.16, type: "triangle" },
  ],
  filled: [
    { frequency: 783.99, delaySec: 0, durationSec: 0.075, gain: 0.14, type: "sine" },
    { frequency: 1046.5, delaySec: 0.07, durationSec: 0.075, gain: 0.15, type: "sine" },
    { frequency: 1567.98, delaySec: 0.14, durationSec: 0.14, gain: 0.17, type: "sine" },
  ],
};

export interface ExecutionTracker {
  observe(data: TradingExecutions): boolean;
  lastIncreasedOrderNos(): readonly string[];
  observeFill(accountRef: string, fill: TradingFillNotice): boolean;
}

export function executionTotalsOf(executions: readonly TradingExecution[]): ReadonlyMap<string, number> {
  const totals = new Map<string, number>();
  for (const execution of executions) {
    totals.set(execution.orderNo, (totals.get(execution.orderNo) ?? 0) + execution.quantity);
  }
  return totals;
}

interface AccountSnapshot {
  day: KstDate | null;
  totals: Map<string, number>;
  unkeyedFills: number;
}

const positiveQuantity = (value: number | null): number => (value !== null && Number.isFinite(value) && value > 0 ? value : 0);

export function createExecutionTracker(): ExecutionTracker {
  const snapshots = new Map<string, AccountSnapshot>();
  let lastIncreased: readonly string[] = [];
  return {
    lastIncreasedOrderNos: () => lastIncreased,
    observe(data: TradingExecutions): boolean {
      lastIncreased = [];
      const nextTotals = executionTotalsOf(data.executions);
      const prev = snapshots.get(data.accountRef);
      if (prev === undefined || (prev.day !== null && prev.day !== data.day)) {
        snapshots.set(data.accountRef, { day: data.day, totals: new Map(nextTotals), unkeyedFills: 0 });
        return false;
      }
      if (prev.day === null) {
        const merged = new Map(nextTotals);
        for (const [orderNo, quantity] of prev.totals) {
          merged.set(orderNo, Math.max(merged.get(orderNo) ?? 0, quantity));
        }
        snapshots.set(data.accountRef, { day: data.day, totals: merged, unkeyedFills: 0 });
        return false;
      }
      const increasedOrderNos: string[] = [];
      const merged = new Map(prev.totals);
      for (const [orderNo, quantity] of nextTotals) {
        if (quantity > (prev.totals.get(orderNo) ?? 0)) {
          increasedOrderNos.push(orderNo);
          merged.set(orderNo, quantity);
        }
      }
      const increased = increasedOrderNos.length > 0;
      lastIncreased = increasedOrderNos;
      const unkeyedFills = increased && prev.unkeyedFills > 0 ? 0 : prev.unkeyedFills;
      snapshots.set(data.accountRef, { day: data.day, totals: merged, unkeyedFills });
      return increased && prev.unkeyedFills === 0;
    },
    observeFill(accountRef: string, fill: TradingFillNotice): boolean {
      let current = snapshots.get(accountRef);
      if (current === undefined) {
        current = { day: null, totals: new Map(), unkeyedFills: 0 };
        snapshots.set(accountRef, current);
      }
      const orderNo = fill.orderNo?.trim() ?? "";
      const delta = positiveQuantity(fill.quantity);
      const cumulative = positiveQuantity(fill.cumulativeQuantity);
      if (orderNo === "" || (delta === 0 && cumulative === 0)) {
        current.unkeyedFills += 1;
        return true;
      }
      const before = current.totals.get(orderNo) ?? 0;
      const next = cumulative > 0 ? cumulative : before + delta;
      if (next <= before) return false;
      current.totals.set(orderNo, next);
      return true;
    },
  };
}

export interface OrderSoundPlayer {
  prime(): void;
  play(kind: OrderSoundKind): void;
  isRunning(): boolean;
  lastPlayedAt(): number;
}

export function createOrderSoundPlayer(createContext?: () => AudioContext | null): OrderSoundPlayer {
  const player = createTonePlayer(createContext);
  return {
    prime: () => player.prime(),
    play: (kind) => {
      player.play(ORDER_SOUND_TONES[kind]);
    },
    isRunning: () => player.isRunning(),
    lastPlayedAt: () => player.lastPlayedAt(),
  };
}

const orderSoundPlayer: TonePlayer = createTonePlayer();
const trackers = new WeakMap<QueryClient, ExecutionTracker>();

const isSoundEnabled = (): boolean => useUiStore.getState().prefs.orderSettings.sound;

function trackerOf(client: QueryClient): ExecutionTracker {
  let tracker = trackers.get(client);
  if (tracker === undefined) {
    tracker = createExecutionTracker();
    trackers.set(client, tracker);
  }
  return tracker;
}

export function primeOrderSound(): void {
  if (isSoundEnabled()) orderSoundPlayer.prime();
}

let lastSpokenAt = Number.NEGATIVE_INFINITY;

export function lastOrderSoundAt(): number {
  return Math.max(orderSoundPlayer.lastPlayedAt(), lastSpokenAt);
}

const playOrderTone = (kind: OrderSoundKind): void => {
  playEventSound(orderSoundPlayer, kind, ORDER_SOUND_TONES[kind]);
};

function speakOrder(kind: OrderSoundKind, sentence: string): void {
  lastSpokenAt = Date.now();
  speak({ topic: "order", sentence, rate: useUiStore.getState().prefs.sounds.speechRate, volume: soundGainOf(kind), onSilent: () => playOrderTone(kind) });
}

const fillSpeech = createFillSpeech({ speak: (sentence) => speakOrder("filled", sentence), playBase: () => playOrderTone("filled") });

function soundOrder(kind: OrderSoundKind, name: string | null): void {
  if (!speaksEvent(kind)) playOrderTone(kind);
  else if (kind === "filled") fillSpeech.begin();
  else speakOrder(kind, acceptedSentence(name, kind === "buy-accepted" ? "buy" : "sell"));
}

export function installOrderSoundPrimer(target: EventTarget | undefined = typeof window === "undefined" ? undefined : window): () => void {
  return installSoundPrimer(isSoundEnabled, orderSoundPlayer, target);
}

const HAPTIC_OF_SOUND: Readonly<Record<OrderSoundKind, HapticKind>> = { "buy-accepted": "accepted", "sell-accepted": "accepted", filled: "filled" };

const orderSoundListeners = new Set<() => void>();

export function subscribeOrderSounds(listener: () => void): () => void {
  orderSoundListeners.add(listener);
  return () => {
    orderSoundListeners.delete(listener);
  };
}

export function playOrderSound(kind: OrderSoundKind, name: string | null = null): void {
  if (isSoundEnabled()) {
    soundOrder(kind, name);
    for (const listener of orderSoundListeners) listener();
  }
  vibrateFor(HAPTIC_OF_SOUND[kind]);
}

export function signalOrderRejected(): void {
  vibrateFor("rejected");
}

const FILL_SIGNAL_MS = 10_000;
const fillSignals = new Map<string, number>();

export function markOrderFilled(orderNo: string, now: number = Date.now()): void {
  for (const [signaledNo, at] of fillSignals) {
    if (now - at > FILL_SIGNAL_MS) fillSignals.delete(signaledNo);
  }
  fillSignals.set(orderNo, now);
}

export function wasOrderFilledSince(orderNo: string, since: number, now: number = Date.now()): boolean {
  const at = fillSignals.get(orderNo);
  return at !== undefined && at >= since && now - at <= FILL_SIGNAL_MS;
}

export interface OrderFillReport {
  readonly orderNo: string;
  readonly code: string;
  readonly side: OrderSide;
  readonly price: number;
  readonly filledQuantity: number;
  readonly remaining: number;
}

const fillListeners = new Set<(report: OrderFillReport) => void>();
const reportedFills = new Set<string>();
const fillOccurrenceListeners = new Set<() => void>();

export function subscribeFillOccurrences(listener: () => void): () => void {
  fillOccurrenceListeners.add(listener);
  return () => {
    fillOccurrenceListeners.delete(listener);
  };
}

let symbolNames: QueryClient | null = null;

const symbolNameOf = (code: string): string | null => symbolNames?.getQueryData<SymbolInfo>(["symbol", code])?.name ?? null;

function announceFillOccurred(client: QueryClient): void {
  symbolNames = client;
  playOrderSound("filled");
  for (const listener of fillOccurrenceListeners) listener();
}

export function subscribeOrderFills(listener: (report: OrderFillReport) => void): () => void {
  fillListeners.add(listener);
  return () => {
    fillListeners.delete(listener);
  };
}

export function reportOrderFill(report: OrderFillReport): void {
  const key = `${report.orderNo}:${report.remaining}`;
  if (reportedFills.has(key)) return;
  reportedFills.add(key);
  fillSpeech.note({ orderNo: report.orderNo, side: report.side, name: symbolNameOf(report.code) });
  for (const listener of fillListeners) listener(report);
  for (const listener of fillOccurrenceListeners) listener();
}

export function observeOrderExecutions(client: QueryClient, data: TradingExecutions): void {
  const tracker = trackerOf(client);
  if (tracker.observe(data)) announceFillOccurred(client);
  const increased = new Set(tracker.lastIncreasedOrderNos());
  for (const orderNo of increased) markOrderFilled(orderNo);
  for (const execution of data.executions) {
    if (increased.has(execution.orderNo)) fillSpeech.note({ orderNo: execution.orderNo, side: execution.side, name: execution.name });
  }
}

export function observeOrderFill(client: QueryClient, accountRef: string, fill: TradingFillNotice): void {
  if (trackerOf(client).observeFill(accountRef, fill)) announceFillOccurred(client);
  const orderNo = fill.orderNo?.trim() ?? "";
  if (orderNo !== "") markOrderFilled(orderNo);
}
