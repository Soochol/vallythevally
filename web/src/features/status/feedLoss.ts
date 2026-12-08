import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WhaleAvailability } from "../../api/socket";
import { DAY_SECONDS, kstDayStart } from "../../lib/kst";
import { describeMarketDay, FIRST_SESSION_SECOND } from "../../lib/marketSession";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { useBrowserOffline } from "../session-moments/useConnectionMoments";
import { serverMarketClosedNow, useServerMarketClosed } from "./marketClosed";
import { useServerTime } from "./useServerTime";

export interface FeedLossContext {
  readonly nowSec: UnixSeconds;
  readonly closedToday: boolean | undefined;
  readonly offline: boolean;
}

export function isRealFeedLoss(context: FeedLossContext, reason?: FeedCloseReason | null): boolean {
  return reason === "connection_limit" || context.offline || describeMarketDay(context.nowSec, context.closedToday).openNow;
}

export interface FeedGapDeps {
  readonly now: () => UnixSeconds;
  readonly closedToday: () => boolean | undefined;
  readonly offline: () => boolean;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export const browserFeedGapDeps: FeedGapDeps = {
  now: () => serverNow(useServerClock.getState().serverTimeOrigin) / 1000,
  closedToday: serverMarketClosedNow,
  offline: () => typeof navigator !== "undefined" && navigator.onLine === false,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface FeedGapSink {
  open(atSec: UnixSeconds): void;
  close?(atSec: UnixSeconds): void;
}

export interface FeedGapGate {
  lost(atSec: UnixSeconds, reason?: FeedCloseReason): void;
  restored(atSec: UnixSeconds): void;
  resynced(): void;
  subscribed(): void;
  delivered(): void;
  dispose(): void;
}

function openedSince(sinceSec: UnixSeconds, nowSec: UnixSeconds, closedToday: boolean | undefined): UnixSeconds | null {
  const opening = kstDayStart(nowSec) + FIRST_SESSION_SECOND;
  return sinceSec < opening && nowSec >= opening && describeMarketDay(opening, closedToday).openNow ? opening : null;
}

export function createFeedGapGate(sink: FeedGapSink, deps: FeedGapDeps = browserFeedGapDeps): FeedGapGate {
  let heldSince: UnixSeconds | null = null;
  let timer: unknown = null;

  const real = (reason?: FeedCloseReason) => isRealFeedLoss({ nowSec: deps.now(), closedToday: deps.closedToday(), offline: deps.offline() }, reason);
  const opening = () => (heldSince === null ? null : openedSince(heldSince, deps.now(), deps.closedToday()));
  const release = () => {
    heldSince = null;
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  };
  const flush = () => {
    const at = opening();
    release();
    if (at !== null) sink.open(at);
  };
  const awaitOpening = () => {
    const nowSec = deps.now();
    const today = kstDayStart(nowSec) + FIRST_SESSION_SECOND;
    const next = today > nowSec ? today : today + DAY_SECONDS;
    timer = deps.setTimer(() => {
      timer = null;
      if (opening() !== null) flush();
      else awaitOpening();
    }, (next - nowSec) * 1000);
  };

  return {
    lost: (atSec, reason) => {
      if (real(reason)) {
        flush();
        sink.open(atSec);
        return;
      }
      if (heldSince !== null) return;
      heldSince = atSec;
      awaitOpening();
    },
    restored: (atSec) => {
      flush();
      sink.close?.(atSec);
    },
    resynced: () => {
      flush();
      const nowSec = Math.floor(deps.now());
      if (real()) sink.open(nowSec);
      sink.close?.(nowSec);
    },
    subscribed: () => {
      if (opening() === null) release();
    },
    delivered: () => {
      if (heldSince === null) return;
      const reopened = opening() !== null;
      flush();
      if (reopened) sink.close?.(Math.floor(deps.now()));
    },
    dispose: release,
  };
}

function useRealFeedLoss(reason?: FeedCloseReason | null): boolean {
  const nowSec = useServerTime("minute");
  const closedToday = useServerMarketClosed();
  const offline = useBrowserOffline();
  return isRealFeedLoss({ nowSec, closedToday, offline }, reason);
}

export function useFeedConnection(socketOpen: boolean, linkLive: boolean, downReason: FeedCloseReason | null) {
  const real = useRealFeedLoss(downReason);
  const lost = !linkLive && real;
  return { connected: socketOpen && !lost, downReason: lost ? downReason : null };
}

export function useShownWhaleAvailability(availability: WhaleAvailability): WhaleAvailability {
  const real = useRealFeedLoss();
  return availability === "interrupted" && !real ? "ready" : availability;
}
