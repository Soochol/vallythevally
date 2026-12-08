import type { FeedCloseReason } from "../api/generated/contract/FeedCloseReason";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { FeedEvent, WhaleSocketEvent } from "../api/socket";
import { kstDayStart } from "../lib/kst";
import { describeMarketDay, FIRST_SESSION_SECOND } from "../lib/marketSession";
import { serverNow, useServerClock } from "../stores/serverClock";

export type FeedLinkState = "live" | "lost" | "quiet";

export type ScreenFeedEvent =
  | Exclude<FeedEvent, { type: "feed_link" } | { type: "resync" }>
  | { readonly type: "feed_link"; readonly sub: string; readonly link: FeedLinkState; readonly at: UnixSeconds; readonly reason?: FeedCloseReason }
  | { readonly type: "resync"; readonly at: UnixSeconds; readonly missed: boolean };

export interface FeedLossContext {
  readonly nowSec: UnixSeconds;
  readonly closedToday: boolean | undefined;
  readonly offline: boolean;
}

export function isRealFeedLoss(context: FeedLossContext, reason?: FeedCloseReason): boolean {
  return reason === "connection_limit" || context.offline || describeMarketDay(context.nowSec, context.closedToday).openNow;
}

export interface FeedLossDeps {
  readonly now: () => UnixSeconds;
  readonly closedToday: () => boolean | undefined;
  readonly offline: () => boolean;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly watch: (changed: () => void) => () => void;
}

export const browserFeedLossDeps: FeedLossDeps = {
  now: () => serverNow(useServerClock.getState().serverTimeOrigin) / 1000,
  closedToday: () => undefined,
  offline: () => typeof navigator !== "undefined" && navigator.onLine === false,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  watch: (changed) => {
    if (typeof window === "undefined") return () => {};
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  },
};

const REJUDGE_EVERY_SECONDS = 60;

function openedSince(sinceSec: UnixSeconds, nowSec: UnixSeconds, closedToday: boolean | undefined): UnixSeconds | null {
  const opening = kstDayStart(nowSec) + FIRST_SESSION_SECOND;
  const crossed = sinceSec < opening && nowSec >= opening;
  return crossed && describeMarketDay(opening, closedToday).openNow ? opening : null;
}

interface Outage {
  readonly since: UnixSeconds;
  readonly link: "lost" | "quiet";
  readonly reason: FeedCloseReason | undefined;
}

function createOutageJudge(report: (link: "lost" | "quiet", atSec: UnixSeconds, reason: FeedCloseReason | undefined) => void, deps: FeedLossDeps) {
  let outage: Outage | null = null;
  let timer: unknown = null;
  let unwatch: (() => void) | null = null;

  const real = (reason?: FeedCloseReason) => isRealFeedLoss({ nowSec: deps.now(), closedToday: deps.closedToday(), offline: deps.offline() }, reason);
  const dueOpening = () => (outage?.link === "quiet" ? openedSince(outage.since, deps.now(), deps.closedToday()) : null);
  const openIfDue = (): boolean => {
    const at = dueOpening();
    if (at === null || outage === null) return false;
    outage = { ...outage, link: "lost" };
    report("lost", at, outage.reason);
    return true;
  };
  const release = () => {
    outage = null;
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    unwatch?.();
    unwatch = null;
  };
  const rejudge = () => {
    openIfDue();
    if (outage === null) return;
    const link = real(outage.reason) ? "lost" : "quiet";
    if (link === outage.link) return;
    const at = Math.floor(deps.now());
    outage = { since: at, link, reason: outage.reason };
    report(link, at, outage.reason);
  };
  const tick = () => {
    timer = deps.setTimer(() => {
      timer = null;
      rejudge();
      if (outage !== null && timer === null) tick();
    }, (REJUDGE_EVERY_SECONDS - (deps.now() % REJUDGE_EVERY_SECONDS)) * 1000);
  };

  return {
    real,
    dueOpening,
    openIfDue,
    release,
    quiet: () => outage?.link === "quiet",
    lost: (atSec: UnixSeconds, reason?: FeedCloseReason) => {
      openIfDue();
      const link = real(reason) ? "lost" : "quiet";
      outage = { since: outage?.link === link ? outage.since : atSec, link, reason };
      unwatch ??= deps.watch(rejudge);
      if (timer === null) tick();
      report(link, atSec, reason);
    },
  };
}

export interface FeedLossGate {
  receive(event: FeedEvent): void;
  dispose(): void;
}

export function createFeedLossGate(sub: string, handler: (event: ScreenFeedEvent) => void, deps: FeedLossDeps = browserFeedLossDeps): FeedLossGate {
  let disposed = false;
  const emit = (event: ScreenFeedEvent) => {
    if (!disposed) handler(event);
  };
  const linked = (link: FeedLinkState, at: UnixSeconds, reason?: FeedCloseReason) =>
    emit(reason === undefined ? { type: "feed_link", sub, link, at } : { type: "feed_link", sub, link, at, reason });
  const judge = createOutageJudge(linked, deps);

  return {
    receive: (event) => {
      switch (event.type) {
        case "feed_link":
          if (!event.live) return judge.lost(event.at, event.reason);
          judge.openIfDue();
          judge.release();
          return linked("live", event.at);
        case "resync":
          judge.openIfDue();
          if (judge.quiet()) judge.release();
          return emit({ type: "resync", at: Math.floor(deps.now()), missed: judge.real() });
        case "feed_subscribed":
          if (judge.dueOpening() === null) judge.release();
          return emit(event);
        case "sub_error":
          return emit(event);
        default: {
          const reopened = judge.openIfDue();
          judge.release();
          if (reopened) linked("live", Math.floor(deps.now()));
          return emit(event);
        }
      }
    },
    dispose: () => {
      disposed = true;
      judge.release();
    },
  };
}

export interface WhaleLossGate {
  receive(event: WhaleSocketEvent): void;
  dispose(): void;
}

export function createWhaleLossGate(handler: (event: WhaleSocketEvent) => void, deps: FeedLossDeps = browserFeedLossDeps): WhaleLossGate {
  const judge = createOutageJudge((link) => handler({ type: "whale_unavailable", reason: "interrupted", quiet: link === "quiet" }), deps);
  return {
    receive: (event) => {
      if (event.type === "whale_unavailable" && event.reason === "interrupted") return judge.lost(Math.floor(deps.now()));
      judge.release();
      handler(event);
    },
    dispose: judge.release,
  };
}

export interface FeedGapSink {
  open(atSec: UnixSeconds): void;
  close?(atSec: UnixSeconds): void;
}

export function recordFeedGap(event: ScreenFeedEvent, sink: FeedGapSink): void {
  if (event.type === "feed_link") {
    if (event.link === "lost") sink.open(event.at);
    else if (event.link === "live") sink.close?.(event.at);
  } else if (event.type === "resync") {
    if (event.missed) sink.open(event.at);
    sink.close?.(event.at);
  }
}
