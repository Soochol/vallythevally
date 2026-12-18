import { useCallback, useEffect, useRef, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ActiveExpectedSession } from "./model";

export const ENDED_HOLD_SEC = 60;
const TICK_INTERVAL_MS = 1000;

export interface ViReleaseMatch {
  readonly market: "krx" | "nxt";
  readonly triggeredAt: UnixSeconds | null;
  readonly releasedAt: UnixSeconds | null;
}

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
  readonly sessionEndAt: UnixSeconds | null;
  readonly outcomeLocked: boolean;
  readonly folded: boolean;
}

interface PendingOutcome {
  readonly scopeKey: string;
  readonly sessionKey: string;
  readonly price: number;
  readonly t: UnixSeconds;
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
  lastPriceAt,
  previousClose,
  suppressViEnd = false,
  releasedVi,
}: {
  readonly activeSession: ActiveExpectedSession | null;
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly lastPriceAt?: UnixSeconds | null;
  readonly previousClose: number | null;
  readonly suppressViEnd?: boolean;
  readonly releasedVi?: ViReleaseMatch | null;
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

  const pendingOutcomeRef = useRef<PendingOutcome | null>(null);
  const [latched, setLatched] = useState<LatchedEnded | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { scopeKey, enabled, session: activeSession, previousClose, lastPrice };

    if (!enabled || prev.scopeKey !== scopeKey) {
      pendingOutcomeRef.current = null;
      setLatched(null);
      return;
    }

    if (activeSession !== null) {
      if (
        pendingOutcomeRef.current !== null &&
        (pendingOutcomeRef.current.scopeKey !== scopeKey ||
          pendingOutcomeRef.current.sessionKey !== activeSession.sessionKey)
      ) {
        pendingOutcomeRef.current = null;
      }
      if (
        activeSession.kind === "auction" &&
        activeSession.awaitingFill !== true &&
        activeSession.endAt !== undefined &&
        lastPrice !== null &&
        lastPriceAt !== undefined &&
        lastPriceAt !== null &&
        lastPriceAt >= activeSession.endAt &&
        pendingOutcomeRef.current === null
      ) {
        pendingOutcomeRef.current = {
          scopeKey,
          sessionKey: activeSession.sessionKey,
          price: lastPrice,
          t: lastPriceAt,
        };
      }
      setLatched(null);
      return;
    }

    if (prev.enabled && prev.session !== null) {
      const pending =
        pendingOutcomeRef.current !== null &&
        pendingOutcomeRef.current.scopeKey === scopeKey &&
        pendingOutcomeRef.current.sessionKey === prev.session.sessionKey
          ? pendingOutcomeRef.current
          : null;
      pendingOutcomeRef.current = null;

      if (prev.session.kind === "vi") {
        if (suppressViEnd) {
          setLatched(null);
          return;
        }
        if (
          releasedVi !== undefined &&
          (releasedVi === null ||
            releasedVi.market !== prev.session.market ||
            releasedVi.triggeredAt !== prev.session.startedAt)
        ) {
          setLatched(null);
          return;
        }
      }

      const endedAtMs = Date.now();
      const sessionEndAt =
        prev.session.kind === "auction"
          ? (prev.session.endAt ?? null)
          : (releasedVi?.releasedAt ?? null);
      const hasTimestamps =
        lastPriceAt !== undefined &&
        lastPriceAt !== null &&
        sessionEndAt !== null;
      const timestampCaptured =
        lastPrice !== null &&
        hasTimestamps &&
        lastPriceAt >= sessionEndAt;
      const capturedNewPrice =
        !hasTimestamps &&
        lastPrice !== null &&
        lastPrice !== prev.lastPrice;
      const outcomeLocked = pending !== null || timestampCaptured || capturedNewPrice;
      const outcomePrice =
        pending !== null
          ? pending.price
          : outcomeLocked
            ? lastPrice
            : null;

      setNowMs(endedAtMs);
      setLatched({
        scopeKey,
        snapshot: {
          session: prev.session,
          previousClose: previousClose ?? prev.previousClose,
          endedAtMs,
          outcomePrice,
        },
        priceAtEnd: lastPrice,
        sessionEndAt,
        outcomeLocked,
        folded: false,
      });
      return;
    }

    if (lastPrice !== null) {
      setLatched((current) => {
        if (current === null || current.scopeKey !== scopeKey || current.outcomeLocked) return current;
        if (lastPriceAt !== undefined && lastPriceAt !== null && current.sessionEndAt !== null) {
          if (lastPriceAt < current.sessionEndAt) return current;
          return {
            ...current,
            snapshot: { ...current.snapshot, outcomePrice: lastPrice },
            outcomeLocked: true,
          };
        }
        if (lastPrice === current.priceAtEnd) return current;
        return {
          ...current,
          snapshot: { ...current.snapshot, outcomePrice: lastPrice },
          outcomeLocked: true,
        };
      });
    }
  }, [activeSession, scopeKey, enabled, previousClose, lastPrice, lastPriceAt, suppressViEnd, releasedVi]);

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
