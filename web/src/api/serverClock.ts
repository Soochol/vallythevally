import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { UnixSeconds } from "./generated/UnixSeconds";
import { useServerCalendarStore } from "./serverMode";
import {
  afterHoursWindows,
  CLOSE_BAR_WAIT_END_SECOND,
  CLOSE_MINUTE_END_SECOND,
  CLOSING_AUCTION_MAX_END_SECOND,
  DEFAULT_TRADING_HOURS,
  FIRST_SESSION_SECOND,
  OPENING_AUCTION_READY_SECOND,
  REGULAR_OPEN_SECOND,
  type TradingHours,
  tradingHoursForTime,
} from "../lib/marketSession";

interface ServerClockState {
  serverTimeOrigin: number | null;
  observe(date: string | null, receivedAt: number): void;
}

export const useServerClock = create<ServerClockState>()((set) => ({
  serverTimeOrigin: null,
  observe: (date, receivedAt) => {
    const sentAt = date === null ? Number.NaN : Date.parse(date);
    if (Number.isNaN(sentAt)) return;
    const origin = sentAt - receivedAt;
    set((s) => (s.serverTimeOrigin !== null && s.serverTimeOrigin >= origin ? s : { serverTimeOrigin: origin }));
  },
}));

export const serverNow = (serverTimeOrigin: number | null): number => (serverTimeOrigin === null ? Date.now() : serverTimeOrigin + performance.now());

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;
const kstSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

export const PRICE_LIMIT_REFRESHES_KST: readonly number[] = [FIRST_SESSION_SECOND, kstSec(8, 30), kstSec(8, 50), REGULAR_OPEN_SECOND];

const DEFAULT_AFTER_HOURS_WINDOWS = afterHoursWindows(DEFAULT_TRADING_HOURS);

export const MARKET_SESSION_BOUNDARIES_KST: readonly number[] = Object.freeze([
  kstSec(0, 0),
  FIRST_SESSION_SECOND,
  DEFAULT_AFTER_HOURS_WINDOWS.preFrom,
  DEFAULT_AFTER_HOURS_WINDOWS.preUntil,
  DEFAULT_AFTER_HOURS_WINDOWS.preDisplayUntil,
  OPENING_AUCTION_READY_SECOND,
  kstSec(8, 50),
  REGULAR_OPEN_SECOND,
  kstSec(15, 20),
  DEFAULT_AFTER_HOURS_WINDOWS.postFrom,
  CLOSE_MINUTE_END_SECOND,
  CLOSING_AUCTION_MAX_END_SECOND,
  CLOSE_BAR_WAIT_END_SECOND,
  DEFAULT_AFTER_HOURS_WINDOWS.postFillsFrom,
  DEFAULT_AFTER_HOURS_WINDOWS.postUntil,
  DEFAULT_AFTER_HOURS_WINDOWS.postDisplayUntil,
  kstSec(20, 0),
]);

export function afterHoursBoundariesKst(hours: TradingHours): readonly number[] {
  const windows = afterHoursWindows(hours);
  return [
    windows.preFrom,
    windows.preUntil,
    windows.preDisplayUntil,
    windows.postFrom,
    windows.postFillsFrom,
    windows.postUntil,
    windows.postDisplayUntil,
  ];
}

export function marketSessionBoundariesFor(hours: TradingHours): readonly number[] {
  if (
    hours.openMinute === DEFAULT_TRADING_HOURS.openMinute &&
    hours.closeMinute === DEFAULT_TRADING_HOURS.closeMinute
  ) {
    return MARKET_SESSION_BOUNDARIES_KST;
  }
  return Array.from(new Set([...MARKET_SESSION_BOUNDARIES_KST, ...afterHoursBoundariesKst(hours)])).sort((a, b) => a - b);
}

const EMPTY_SUBSCRIBE = () => () => {};

function readServerSecond(origin: number | null = useServerClock.getState().serverTimeOrigin): UnixSeconds {
  return Math.floor(serverNow(origin) / 1000);
}

function nextSecondDelayMs(nowMs: number): number {
  const remainder = ((Math.floor(nowMs) % 1000) + 1000) % 1000;
  return Math.max(16, 1000 - remainder);
}

export function nextBoundaryDelayMs(nowMs: number, boundariesKstSec: readonly number[]): number {
  const nowSec = Math.floor(nowMs / 1000);
  const tod = ((nowSec + KST_OFFSET_SECONDS) % DAY_SECONDS + DAY_SECONDS) % DAY_SECONDS;
  const next = boundariesKstSec.find((boundary) => boundary > tod);
  const deltaSec = next === undefined ? DAY_SECONDS - tod + boundariesKstSec[0]! : next - tod;
  const targetMs = (nowSec + deltaSec) * 1000;
  return Math.max(16, targetMs - nowMs);
}

function createServerClockStore(
  nextDelayMs: (nowMs: number) => number,
  subscribeInvalidation?: (onInvalidate: () => void) => () => void,
) {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeOrigin: (() => void) | undefined;
  let unsubscribeInvalidation: (() => void) | undefined;
  let active = false;
  let currentSecond = readServerSecond();

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = (nowMs: number) => {
    clearTimer();
    timer = setTimeout(tick, nextDelayMs(nowMs));
  };

  const notifyIfChanged = (nextSecond: UnixSeconds) => {
    if (nextSecond === currentSecond) return;
    currentSecond = nextSecond;
    for (const listener of listeners) listener();
  };

  const tick = () => {
    const nowMs = serverNow(useServerClock.getState().serverTimeOrigin);
    notifyIfChanged(Math.floor(nowMs / 1000));
    schedule(nowMs);
  };

  const syncAndSchedule = () => {
    const nowMs = serverNow(useServerClock.getState().serverTimeOrigin);
    notifyIfChanged(Math.floor(nowMs / 1000));
    schedule(nowMs);
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (!active) {
      active = true;
      const nowMs = serverNow(useServerClock.getState().serverTimeOrigin);
      currentSecond = Math.floor(nowMs / 1000);
      schedule(nowMs);
      unsubscribeOrigin = useServerClock.subscribe(() => {
        syncAndSchedule();
      });
      unsubscribeInvalidation = subscribeInvalidation?.(() => {
        syncAndSchedule();
      });
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        active = false;
        clearTimer();
        unsubscribeOrigin?.();
        unsubscribeOrigin = undefined;
        unsubscribeInvalidation?.();
        unsubscribeInvalidation = undefined;
      }
    };
  };

  const getSnapshot = (): UnixSeconds => {
    if (!active) currentSecond = readServerSecond();
    return currentSecond;
  };

  return { subscribe, getSnapshot };
}

const serverSecondsStore = createServerClockStore(nextSecondDelayMs);
const marketBoundaryStore = createServerClockStore(
  (nowMs) =>
    nextBoundaryDelayMs(
      nowMs,
      marketSessionBoundariesFor(tradingHoursForTime(Math.floor(nowMs / 1000), useServerCalendarStore.getState().tradingHours)),
    ),
  (onInvalidate) =>
    useServerCalendarStore.subscribe((state, prev) => {
      if (state.tradingHours !== prev.tradingHours) onInvalidate();
    }),
);

function useClockStore(store: ReturnType<typeof createServerClockStore>, enabled: boolean): UnixSeconds {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const frozen = useMemo(() => readServerSecond(origin), [origin, enabled]);
  const getFrozen = () => frozen;
  return useSyncExternalStore(
    enabled ? store.subscribe : EMPTY_SUBSCRIBE,
    enabled ? store.getSnapshot : getFrozen,
    getFrozen,
  );
}

export function useServerSeconds(enabled = true): UnixSeconds {
  return useClockStore(serverSecondsStore, enabled);
}

export function useMarketSessionSeconds(enabled: boolean, tickEverySecond: boolean): UnixSeconds {
  const fast = useClockStore(serverSecondsStore, enabled && tickEverySecond);
  const boundary = useClockStore(marketBoundaryStore, enabled && !tickEverySecond);
  return tickEverySecond ? fast : boundary;
}
