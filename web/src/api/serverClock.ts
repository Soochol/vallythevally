import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { UnixSeconds } from "./generated/UnixSeconds";
import { useServerCalendarStore } from "./serverMode";
import { FUTURES_STATUS_BOUNDARIES_KST } from "../lib/intradayTimeAxis";
import {
  afterHoursWindows,
  CLOSING_BOOK_CLEAR_SECOND,
  DEFAULT_TRADING_HOURS,
  FIRST_SESSION_SECOND,
  LAST_SESSION_SECOND,
  sessionSchedule,
  type SessionSchedule,
  type TradingHours,
  tradingHoursForTime,
} from "../lib/marketSession";

interface ServerClockState {
  serverTimeOrigin: number | null;
  wallSkewMs: number;
  observe(date: string | null, receivedAt: number): void;
}

const WALL_SKEW_TOLERANCE_MS = 250;

export const useServerClock = create<ServerClockState>()((set) => ({
  serverTimeOrigin: null,
  wallSkewMs: 0,
  observe: (date, receivedAt) => {
    const sentAt = date === null ? Number.NaN : Date.parse(date);
    if (Number.isNaN(sentAt)) return;
    set((s) => {
      const origin = Math.max(s.serverTimeOrigin ?? Number.NEGATIVE_INFINITY, sentAt - receivedAt);
      const wallSkewMs = origin + performance.now() - Date.now();
      return origin === s.serverTimeOrigin && Math.abs(wallSkewMs - s.wallSkewMs) < WALL_SKEW_TOLERANCE_MS ? s : { serverTimeOrigin: origin, wallSkewMs };
    });
  },
}));

export const serverNow = (serverTimeOrigin: number | null): number => (serverTimeOrigin === null ? Date.now() : serverTimeOrigin + performance.now());

export const wallNow = (): number => Date.now() + useServerClock.getState().wallSkewMs;

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;
const kstSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

function buildPriceLimitRefreshesKst(schedule: SessionSchedule): readonly number[] {
  return Object.freeze(
    Array.from(
      new Set([
        FIRST_SESSION_SECOND,
        schedule.openingAuctionStart,
        schedule.combinedOpeningAuctionStart,
        schedule.regularOpen,
      ]),
    ).sort((a, b) => a - b),
  );
}

const priceLimitRefreshesCache = new WeakMap<SessionSchedule, readonly number[]>();

export const PRICE_LIMIT_REFRESHES_KST: readonly number[] = buildPriceLimitRefreshesKst(sessionSchedule(DEFAULT_TRADING_HOURS));
priceLimitRefreshesCache.set(sessionSchedule(DEFAULT_TRADING_HOURS), PRICE_LIMIT_REFRESHES_KST);

export function priceLimitRefreshesKst(hours: TradingHours = DEFAULT_TRADING_HOURS): readonly number[] {
  const schedule = sessionSchedule(hours);
  const cached = priceLimitRefreshesCache.get(schedule);
  if (cached !== undefined) return cached;
  const next = buildPriceLimitRefreshesKst(schedule);
  priceLimitRefreshesCache.set(schedule, next);
  return next;
}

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

function sessionScheduleBoundariesKst(hours: TradingHours): readonly number[] {
  const schedule = sessionSchedule(hours);
  return [
    schedule.openingAuctionStart,
    schedule.openingAuctionReady,
    schedule.combinedOpeningAuctionStart,
    schedule.regularOpen,
    schedule.closingAuctionStart,
    schedule.regularClose,
    schedule.closeMinuteEnd,
    schedule.closeMinuteBookReady,
    schedule.closingAuctionMaxEnd,
    schedule.closeBarWaitEnd,
    schedule.nxtAfterAuctionEnd,
    schedule.closeRetryEnd,
  ];
}

function boundariesForHours(hours: TradingHours): readonly number[] {
  return Array.from(
    new Set([
      kstSec(0, 0),
      CLOSING_BOOK_CLEAR_SECOND,
      FIRST_SESSION_SECOND,
      ...afterHoursBoundariesKst(hours),
      ...sessionScheduleBoundariesKst(hours),
      LAST_SESSION_SECOND,
    ]),
  ).sort((a, b) => a - b);
}

const marketSessionBoundariesCache = new WeakMap<SessionSchedule, readonly number[]>();
export const MARKET_SESSION_BOUNDARIES_KST: readonly number[] = Object.freeze(boundariesForHours(DEFAULT_TRADING_HOURS));
marketSessionBoundariesCache.set(sessionSchedule(DEFAULT_TRADING_HOURS), MARKET_SESSION_BOUNDARIES_KST);

export function marketSessionBoundariesFor(hours: TradingHours): readonly number[] {
  const schedule = sessionSchedule(hours);
  const cached = marketSessionBoundariesCache.get(schedule);
  if (cached !== undefined) return cached;
  const next = Object.freeze(boundariesForHours(hours));
  marketSessionBoundariesCache.set(schedule, next);
  return next;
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

  const notify = (nextSecond: UnixSeconds) => {
    currentSecond = nextSecond;
    for (const listener of listeners) listener();
  };

  const notifyIfChanged = (nextSecond: UnixSeconds) => {
    if (nextSecond !== currentSecond) notify(nextSecond);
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
        const nowMs = serverNow(useServerClock.getState().serverTimeOrigin);
        notify(Math.floor(nowMs / 1000));
        schedule(nowMs);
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
const createMarketBoundaryStore = () =>
  createServerClockStore(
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

const marketBoundaryStore = createMarketBoundaryStore();

export const subscribeMarketBoundary = createMarketBoundaryStore().subscribe;

const MINUTE_MS = 60_000;
const serverMinutesStore = createServerClockStore((nowMs) => MINUTE_MS - (nowMs % MINUTE_MS));

const futuresBoundaryStore = createServerClockStore((nowMs) => nextBoundaryDelayMs(nowMs, FUTURES_STATUS_BOUNDARIES_KST));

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

export function useServerMinute(): UnixSeconds {
  return useClockStore(serverMinutesStore, true);
}

export function useServerSeconds(enabled = true): UnixSeconds {
  return useClockStore(serverSecondsStore, enabled);
}

export function useMarketSessionSeconds(enabled: boolean, tickEverySecond: boolean): UnixSeconds {
  const fast = useClockStore(serverSecondsStore, enabled && tickEverySecond);
  const boundary = useClockStore(marketBoundaryStore, enabled && !tickEverySecond);
  return tickEverySecond ? fast : boundary;
}

export function useServerTimePassed(deadlineMs: number): boolean {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const hasPassed = () => serverNow(origin) > deadlineMs;
  return useSyncExternalStore(hasPassed() ? EMPTY_SUBSCRIBE : serverSecondsStore.subscribe, hasPassed, hasPassed);
}

export function useFuturesBoundarySeconds(enabled: boolean): UnixSeconds {
  return useClockStore(futuresBoundaryStore, enabled);
}
