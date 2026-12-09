import { useMemo, useSyncExternalStore } from "react";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { serverNow, useServerClock } from "./serverClock";

const TICK_MS = 1_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let stopOriginWatch: (() => void) | null = null;
let cached: UnixSeconds = 0;

const readSeconds = (): UnixSeconds => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);

function refresh(): void {
  const next = readSeconds();
  if (next === cached) return;
  cached = next;
  for (const listener of [...listeners]) listener();
}

function start(): void {
  cached = readSeconds();
  timer = setInterval(refresh, TICK_MS);
  stopOriginWatch = useServerClock.subscribe(refresh);
}

function stop(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  stopOriginWatch?.();
  stopOriginWatch = null;
}

export function subscribeSessionClock(listener: () => void): () => void {
  if (listeners.size === 0) start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

export const sessionNow = (): UnixSeconds => (listeners.size === 0 ? readSeconds() : cached);

const neverChanges = (): (() => void) => () => {};

export function useSessionClock<T extends string | number | boolean | null>(enabled: boolean, select: (now: UnixSeconds) => T): T {
  return useSyncExternalStore(enabled ? subscribeSessionClock : neverChanges, () => select(sessionNow()));
}

export function useStageSecond(enabled: boolean, stageOf: (now: UnixSeconds) => string): UnixSeconds {
  const stage = useSessionClock(enabled, stageOf);
  return useMemo(sessionNow, [stage]);
}
