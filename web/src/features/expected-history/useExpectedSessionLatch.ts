import { useCallback, useEffect, useRef, useState } from "react";
import type { ActiveExpectedSession } from "./model";

export const ENDED_HOLD_SEC = 60;
const TICK_INTERVAL_MS = 1000;

export interface EndedSessionSnapshot {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly endedAtMs: number;
  readonly outcomePrice: number | null;
}

export type ExpectedLatchState =
  | { readonly phase: "active"; readonly session: ActiveExpectedSession }
  | { readonly phase: "ended_hold"; readonly ended: EndedSessionSnapshot; readonly remainingHoldSec: number }
  | { readonly phase: "ended_chip"; readonly ended: EndedSessionSnapshot }
  | { readonly phase: "idle" };

interface LatchedEnded {
  readonly scopeKey: string;
  readonly snapshot: EndedSessionSnapshot;
  readonly folded: boolean;
}

export function remainingHoldSeconds(endedAtMs: number, nowMs: number): number {
  const elapsedSec = Math.max(0, Math.floor((nowMs - endedAtMs) / 1000));
  return Math.max(0, ENDED_HOLD_SEC - elapsedSec);
}

export function useExpectedSessionLatch({
  activeSession,
  scopeKey,
  enabled,
  lastPrice,
  previousClose,
}: {
  readonly activeSession: ActiveExpectedSession | null;
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
}): {
  readonly state: ExpectedLatchState;
  readonly foldToChip: () => void;
} {
  const prevRef = useRef<{
    readonly scopeKey: string;
    readonly enabled: boolean;
    readonly session: ActiveExpectedSession | null;
    readonly previousClose: number | null;
  }>({
    scopeKey,
    enabled,
    session: activeSession,
    previousClose,
  });

  const [latched, setLatched] = useState<LatchedEnded | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { scopeKey, enabled, session: activeSession, previousClose };

    if (!enabled || prev.scopeKey !== scopeKey) {
      setLatched(null);
      return;
    }

    if (activeSession !== null) {
      setLatched(null);
      return;
    }

    if (prev.enabled && prev.session !== null) {
      const endedAtMs = Date.now();
      setNowMs(endedAtMs);
      setLatched({
        scopeKey,
        snapshot: {
          session: prev.session,
          previousClose: previousClose ?? prev.previousClose,
          endedAtMs,
          outcomePrice: lastPrice,
        },
        folded: false,
      });
    }
  }, [activeSession, scopeKey, enabled, previousClose, lastPrice]);

  const currentLatched =
    latched !== null && latched.scopeKey === scopeKey && enabled && activeSession === null
      ? latched
      : null;

  const holdRemaining =
    currentLatched !== null && !currentLatched.folded
      ? remainingHoldSeconds(currentLatched.snapshot.endedAtMs, nowMs)
      : 0;

  useEffect(() => {
    if (currentLatched === null || currentLatched.folded || holdRemaining <= 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [currentLatched, holdRemaining]);

  const foldToChip = useCallback(() => {
    setLatched((prev) => (prev === null ? null : { ...prev, folded: true }));
  }, []);

  if (!enabled) {
    return { state: { phase: "idle" }, foldToChip };
  }
  if (activeSession !== null) {
    return { state: { phase: "active", session: activeSession }, foldToChip };
  }
  if (currentLatched !== null) {
    const resolvedSnapshot: EndedSessionSnapshot =
      lastPrice !== null && currentLatched.snapshot.outcomePrice !== lastPrice
        ? { ...currentLatched.snapshot, outcomePrice: lastPrice }
        : currentLatched.snapshot;
    if (!currentLatched.folded && holdRemaining > 0) {
      return {
        state: { phase: "ended_hold", ended: resolvedSnapshot, remainingHoldSec: holdRemaining },
        foldToChip,
      };
    }
    return {
      state: { phase: "ended_chip", ended: resolvedSnapshot },
      foldToChip,
    };
  }
  return { state: { phase: "idle" }, foldToChip };
}
