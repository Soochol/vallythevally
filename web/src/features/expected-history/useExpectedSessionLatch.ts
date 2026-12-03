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
  readonly priceAtEnd: number | null;
  readonly outcomeLocked: boolean;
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
  suppressViEnd = false,
}: {
  readonly activeSession: ActiveExpectedSession | null;
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly suppressViEnd?: boolean;
}): {
  readonly state: ExpectedLatchState;
  readonly foldToChip: () => void;
} {
  const prevRef = useRef<{
    readonly scopeKey: string;
    readonly enabled: boolean;
    readonly session: ActiveExpectedSession | null;
    readonly previousClose: number | null;
    readonly lastPrice: number | null;
  }>({
    scopeKey,
    enabled,
    session: activeSession,
    previousClose,
    lastPrice,
  });

  const [latched, setLatched] = useState<LatchedEnded | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { scopeKey, enabled, session: activeSession, previousClose, lastPrice };

    if (!enabled || prev.scopeKey !== scopeKey) {
      setLatched(null);
      return;
    }

    if (activeSession !== null) {
      setLatched(null);
      return;
    }

    if (prev.enabled && prev.session !== null) {
      if (prev.session.kind === "vi" && suppressViEnd) {
        setLatched(null);
        return;
      }
      const endedAtMs = Date.now();
      const capturedNewPrice = lastPrice !== null && lastPrice !== prev.lastPrice;
      setNowMs(endedAtMs);
      setLatched({
        scopeKey,
        snapshot: {
          session: prev.session,
          previousClose: previousClose ?? prev.previousClose,
          endedAtMs,
          outcomePrice: lastPrice,
        },
        priceAtEnd: lastPrice,
        outcomeLocked: capturedNewPrice,
        folded: false,
      });
      return;
    }

    if (lastPrice !== null) {
      setLatched((current) => {
        if (current === null || current.scopeKey !== scopeKey || current.outcomeLocked) return current;
        if (lastPrice === current.priceAtEnd) return current;
        return {
          ...current,
          snapshot: { ...current.snapshot, outcomePrice: lastPrice },
          outcomeLocked: true,
        };
      });
    }
  }, [activeSession, scopeKey, enabled, previousClose, lastPrice, suppressViEnd]);

  const currentLatched =
    latched !== null && latched.scopeKey === scopeKey && enabled && activeSession === null
      ? latched
      : null;

  const holdRemaining =
    currentLatched !== null && !currentLatched.folded
      ? remainingHoldSeconds(currentLatched.snapshot.endedAtMs, nowMs)
      : 0;
  const holdActive = currentLatched !== null && !currentLatched.folded && holdRemaining > 0;
  const latchedEndedAt = currentLatched?.snapshot.endedAtMs ?? null;

  useEffect(() => {
    if (!holdActive) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [holdActive, latchedEndedAt]);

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
    if (!currentLatched.folded && holdRemaining > 0) {
      return {
        state: { phase: "ended_hold", ended: currentLatched.snapshot, remainingHoldSec: holdRemaining },
        foldToChip,
      };
    }
    return {
      state: { phase: "ended_chip", ended: currentLatched.snapshot },
      foldToChip,
    };
  }
  return { state: { phase: "idle" }, foldToChip };
}
