import type { FeedRequest, FeedEvent, SubEvent } from "./marketSocket";
import type { SeriesKey } from "../api/bars";
import { serverNow, useServerClock, wallNow } from "../api/serverClock";
import type { HubFeed } from "./client";
import { type BarRoute, FeedContinuity, type FeedRoute, hubBarRoute, hubFeedRoute } from "./hubRoutes";
import { pastSeed, serverPastBars, shareMainLoadsWithSeeds, type PastBars } from "./direct/pastBars";
import { type HubEvent, type QuoteTier, type StreamRef, type SubscribeOptions } from "./protocol";
import type { BookVenue } from "../vault/protocol";
import { type SeatWants, WANT_PRIORITY, type WantPriority } from "./seats";

export const HANDOVER_MAX_MS = 2_000;
export const UPGRADE_HYSTERESIS_MS = 5_000;
export const HUB_BARS_WAIT_MS = 5_000;

export interface PresenceView {
  direct(symbol: string): boolean;
  directOnly?(symbol: string): boolean;
  subscribe(listener: () => void): () => void;
}

export interface DirectEngine {
  readonly feed: Pick<HubFeed, "subscribe">;
  readonly presence: PresenceView;
  readonly wants: SeatWants;
}

export interface RouterDeps {
  readonly now: () => number;
  readonly wallNow?: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export const browserRouterDeps: RouterDeps = { now: () => serverNow(useServerClock.getState().serverTimeOrigin), wallNow, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };

interface Source<Request, Event> {
  subscribe(request: Request, sub: string, handler: (event: Event) => void): () => void;
}

interface ReportedLoss {
  readonly down: boolean;
  readonly rejected: boolean;
}

interface EventKinds<Event> {
  subscribed(event: Event): boolean;
  link(event: Event): boolean;
  linkDown(event: Event): boolean;
  rejected(event: Event): boolean;
  data(event: Event): boolean;
  again(event: Event, lost: ReportedLoss, nowMs: number): readonly Event[];
  gapAfterSwitch?(shown: Event | null, next: Event, openedAtMs: number): Event | null;
}

type HandleWhich = "direct" | "fallback" | "limited";

interface Handle<Event> {
  readonly which: HandleWhich;
  readonly buffer: Event[];
  lost: Event | null;
  stop: () => void;
}

interface Switching<Request, Event> {
  readonly request: Request;
  readonly sub: string;
  readonly symbol: string;
  readonly carries: boolean;
  readonly blockFallback?: boolean;
  readonly direct: Source<Request, Event>;
  readonly fallback: Source<Request, Event>;
  readonly limited?: Source<Request, Event>;
  readonly kinds: EventKinds<Event>;
  readonly engine: { readonly presence: PresenceView; readonly wants: Pick<SeatWants, "add"> };
  readonly deps: RouterDeps;
  readonly priority: WantPriority;
  readonly venueBook?: BookVenue;
  readonly handler: (event: Event) => void;
}

function switching<Request, Event>(o: Switching<Request, Event>): () => void {
  const { kinds, deps } = o;
  const isLost = (event: Event): boolean => kinds.linkDown(event) || kinds.rejected(event);
  const releaseWant = o.carries ? o.engine.wants.add(o.symbol, o.priority, o.venueBook) : () => {};
  let awaitingDirectDrop = false;
  const markDirectLost = (): void => {
    awaitingDirectDrop = o.engine.presence.direct(o.symbol);
  };
  const wantDirect = (): boolean => o.carries && !awaitingDirectDrop && o.engine.presence.direct(o.symbol);
  const wantLimited = (): boolean => (o.blockFallback ?? o.carries) && o.limited !== undefined && o.engine.presence.directOnly?.(o.symbol) === true;
  const desired = (): HandleWhich => (wantDirect() ? "direct" : wantLimited() ? "limited" : "fallback");
  let closed = false;
  let delivered = false;
  let reportedDown = false;
  let reportedRejected = false;
  let lastUpgradeAt = Number.NEGATIVE_INFINITY;
  let active: Handle<Event>;
  let pending: Handle<Event> | null = null;
  let handoverTimer: unknown = null;
  let evalTimer: unknown = null;

  const openedAtMs = deps.now();
  let lastShown: Event | null = null;
  let justSwitched = false;

  const show = (event: Event): void => {
    if (kinds.data(event)) {
      const gap = justSwitched ? (kinds.gapAfterSwitch?.(lastShown, event, openedAtMs) ?? null) : null;
      justSwitched = false;
      lastShown = event;
      if (gap !== null) o.handler(gap);
    }
    o.handler(event);
  };

  const deliver = (event: Event): void => {
    if (kinds.subscribed(event) && delivered) {
      const again = kinds.again(event, { down: reportedDown, rejected: reportedRejected }, deps.now());
      reportedDown = false;
      reportedRejected = false;
      for (const next of again) show(next);
      return;
    }
    if (kinds.subscribed(event)) {
      delivered = true;
      reportedDown = false;
      reportedRejected = false;
    } else if (kinds.link(event)) {
      reportedDown = kinds.linkDown(event);
    } else if (kinds.rejected(event)) {
      reportedRejected = true;
    }
    show(event);
  };

  const cancelPending = (): void => {
    if (pending === null) return;
    if (handoverTimer !== null) deps.clearTimer(handoverTimer);
    handoverTimer = null;
    const stale = pending;
    pending = null;
    stale.stop();
    const alreadyReported = active.lost !== null && (kinds.rejected(active.lost) ? reportedRejected : reportedDown);
    if (!alreadyReported && active.lost !== null) deliver(active.lost);
  };

  const open = (which: HandleWhich): Handle<Event> => {
    const handle: Handle<Event> = { which, buffer: [], lost: null, stop: () => {} };
    if (pending === null && active === undefined) active = handle;
    else pending = handle;
    const source = which === "direct" ? o.direct : which === "limited" ? o.limited! : o.fallback;
    handle.stop = source.subscribe(o.request, o.sub, (event) => onEvent(handle, event));
    return handle;
  };

  const onEvent = (handle: Handle<Event>, event: Event): void => {
    if (closed) return;
    if (isLost(event)) handle.lost = event;
    else if (kinds.subscribed(event) || kinds.link(event) || kinds.data(event)) handle.lost = null;
    if (handle === active) {
      if (isLost(event)) {
        if (handle.which === "direct") markDirectLost();
        evaluate();
      }
      if (handle !== active) return;
      if (pending !== null && isLost(event) && pending.buffer.some(kinds.subscribed)) {
        handover();
        return;
      }
      if (pending !== null && (kinds.link(event) || kinds.subscribed(event) || isLost(event))) return;
      return deliver(event);
    }
    if (handle !== pending) return;
    if (handle.which === "direct" && isLost(event)) {
      markDirectLost();
      cancelPending();
      return;
    }
    handle.buffer.push(event);
    if (kinds.data(event) || kinds.rejected(event) || (active.lost !== null && kinds.subscribed(event))) handover();
  };

  const handover = (): void => {
    const next = pending;
    if (next === null) return;
    if (handoverTimer !== null) deps.clearTimer(handoverTimer);
    handoverTimer = null;
    const previous = active;
    justSwitched = true;
    active = next;
    pending = null;
    previous.stop();
    if (next.buffer.length === 0 && previous.lost !== null) deliver(previous.lost);
    for (const event of next.buffer.splice(0)) deliver(event);
    evaluate();
  };

  const evaluate = (): void => {
    if (closed) return;
    if (awaitingDirectDrop && !o.engine.presence.direct(o.symbol)) awaitingDirectDrop = false;
    if (pending !== null) return;
    const which = desired();
    if (which === active.which) return;
    if (which === "direct") {
      const wait = lastUpgradeAt + UPGRADE_HYSTERESIS_MS - deps.now();
      if (wait > 0) {
        if (evalTimer === null) {
          evalTimer = deps.setTimer(() => {
            evalTimer = null;
            evaluate();
          }, wait);
        }
        return;
      }
      lastUpgradeAt = deps.now();
    }
    const handle = open(which);
    if (pending === handle) handoverTimer = deps.setTimer(() => {
      handoverTimer = null;
      handover();
    }, HANDOVER_MAX_MS);
  };

  const first = desired();
  if (first === "direct") lastUpgradeAt = deps.now();
  open(first);
  const stopPresence = o.engine.presence.subscribe(evaluate);

  return () => {
    if (closed) return;
    closed = true;
    stopPresence();
    releaseWant();
    if (handoverTimer !== null) deps.clearTimer(handoverTimer);
    if (evalTimer !== null) deps.clearTimer(evalTimer);
    active.stop();
    pending?.stop();
  };
}

const feedKinds: EventKinds<FeedEvent> = {
  subscribed: (event) => event.type === "feed_subscribed",
  link: (event) => event.type === "feed_link",
  linkDown: (event) => event.type === "feed_link" && !event.live,
  rejected: (event) => event.type === "sub_error",
  data: (event) => event.type.startsWith("feed_") && event.type !== "feed_subscribed" && event.type !== "feed_link",
  again: (event, lost, nowMs) => {
    if (event.type !== "feed_subscribed") return [];
    const next: FeedEvent[] = [];
    if (lost.rejected) next.push(event);
    if (lost.down) next.push({ type: "feed_link", sub: event.sub, live: true, at: Math.floor(nowMs / 1000) });
    return next;
  },
};

const barTimeOf = (event: SubEvent | null): number | null => {
  switch (event?.type) {
    case "bar":
    case "confirmed":
      return event.bar.t;
    case "subscribed":
      return event.current?.t ?? null;
    default:
      return null;
  }
};

const barKinds: EventKinds<SubEvent> = {
  subscribed: (event) => event.type === "subscribed",
  link: () => false,
  linkDown: () => false,
  rejected: (event) => event.type === "sub_error",
  data: (event) => event.type === "bar" || event.type === "confirmed" || (event.type === "subscribed" && event.current !== null),
  again: (event, lost) => {
    if (event.type !== "subscribed") return [];
    if (lost.rejected || lost.down) return [event];
    return event.current !== null ? [{ type: "bar", sub: event.sub, seq: event.seq, bar: event.current }] : [];
  },
  gapAfterSwitch: (shown, next, openedAtMs) => {
    const shownAt = barTimeOf(shown);
    const nextAt = barTimeOf(next);
    if (nextAt === null) return null;
    const continues = shownAt === null ? nextAt * 1000 <= openedAtMs : shownAt === nextAt;
    return continues ? null : { type: "resync" };
  },
};

const quoteKinds: EventKinds<HubEvent> = {
  subscribed: (event) => event.type === "subscribed",
  link: (event) => event.type === "link",
  linkDown: (event) => event.type === "link" && !event.live,
  rejected: (event) => event.type === "rejected",
  data: (event) => event.type === "frame",
  again: (event, lost) => ((lost.down || lost.rejected) && event.type === "subscribed" ? [event] : []),
};

const hubSource = (feed: Pick<HubFeed, "subscribe">, options?: SubscribeOptions): Source<StreamRef, HubEvent> => ({
  subscribe: (ref, _sub, handler) =>
    options !== undefined ? feed.subscribe(ref, handler, options) : feed.subscribe(ref, handler),
});

const unsupportedSource: Source<StreamRef, HubEvent> = {
  subscribe: (ref, _sub, handler) => {
    handler({ type: "rejected", stream: ref, reason: "unsupported_stream" });
    return () => {};
  },
};

const limitedQuoteSource: Source<StreamRef, HubEvent> = {
  subscribe: (ref, _sub, handler) => {
    handler({ type: "rejected", stream: ref, reason: "subscription_limit" });
    return () => {};
  },
};

const limitedFeedSource: Source<FeedRequest, FeedEvent> = {
  subscribe: (_request, sub, handler) => {
    handler({ type: "sub_error", sub, code: "realtime_limit" });
    return () => {};
  },
};

const limitedBarSource: Source<SeriesKey, SubEvent> = {
  subscribe: (_key, sub, handler) => {
    handler({ type: "sub_error", sub, code: "realtime_limit" });
    return () => {};
  },
};

const engineCarriesFeed = (request: FeedRequest): boolean => {
  if (request.kind === "program" || request.kind === "brokers" || request.kind === "book") return true;
  return request.kind === "trades" && (request.venue ?? "combined") === "combined";
};

const feedPriority = (request: FeedRequest): WantPriority => {
  if (request.kind === "book") return WANT_PRIORITY.book;
  if (request.kind === "trades") return WANT_PRIORITY.trades;
  return WANT_PRIORITY.other;
};

const feedVenueBook = (request: FeedRequest): BookVenue | undefined =>
  request.kind === "book" && request.nxtEnabled === true && (request.venue === "krx" || request.venue === "nxt")
    ? request.venue
    : undefined;

export function directFeedRoute(engine: DirectEngine, fallback: FeedRoute, deps: RouterDeps = browserRouterDeps): FeedRoute {
  const direct = hubFeedRoute(engine.feed);
  return {
    handles: () => true,
    subscribe: (request, sub, handler) => {
      const continuity = new FeedContinuity(deps.now());
      const continued = (route: FeedRoute): Source<FeedRequest, FeedEvent> => ({ subscribe: (wanted, id, receive) => route.subscribe(wanted, id, receive, continuity) });
      const carries = direct.handles(request) && engineCarriesFeed(request);
      const blockFallback = carries || request.kind === "trades";
      const venueBook = feedVenueBook(request);
      return switching<FeedRequest, FeedEvent>({
        request,
        sub,
        symbol: request.symbol,
        carries,
        blockFallback,
        direct: continued(direct),
        fallback: continued(fallback),
        limited: limitedFeedSource,
        kinds: feedKinds,
        engine,
        deps,
        priority: feedPriority(request),
        ...(venueBook !== undefined ? { venueBook } : {}),
        handler,
      });
    },
  };
}

export function directBarRoute(engine: DirectEngine, fallback: BarRoute, past: PastBars = serverPastBars, deps: RouterDeps = browserRouterDeps): BarRoute {
  shareMainLoadsWithSeeds();
  const direct = hubBarRoute(engine.feed, pastSeed(past), deps.now, past, deps.wallNow);
  return {
    handles: () => true,
    subscribe: (key, sub, handler) =>
      switching<SeriesKey, SubEvent>({
        request: key,
        sub,
        symbol: key.symbol,
        carries: direct.handles(key),
        direct,
        fallback,
        limited: limitedBarSource,
        kinds: barKinds,
        engine,
        deps,
        priority: WANT_PRIORITY.bars,
        handler,
      }),
  };
}

function watchHubBars(hub: Pick<HubFeed, "subscribe">, ref: StreamRef, deps: RouterDeps): PresenceView & { readonly stop: () => void } {
  const listeners = new Set<() => void>();
  let serving = true;
  let waiting: unknown = null;
  const settle = (next: boolean): void => {
    if (waiting !== null) deps.clearTimer(waiting);
    waiting = null;
    if (serving === next) return;
    serving = next;
    for (const listener of [...listeners]) listener();
  };
  waiting = deps.setTimer(() => {
    waiting = null;
    settle(false);
  }, HUB_BARS_WAIT_MS);
  const unsubscribe = hub.subscribe(ref, (event) => {
    if (event.type === "subscribed" || event.type === "frame") settle(true);
    else if (event.type === "link") settle(event.live);
    else settle(false);
  });
  return {
    direct: () => serving,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => {
      unsubscribe();
      if (waiting !== null) deps.clearTimer(waiting);
      waiting = null;
      listeners.clear();
    },
  };
}

const NO_SEATS: Pick<SeatWants, "add"> = { add: () => () => {} };

export function hubBarsOrPolling(hub: Pick<HubFeed, "subscribe">, bars: BarRoute, polling: BarRoute, deps: RouterDeps = browserRouterDeps): BarRoute {
  return {
    handles: (key) => bars.handles(key),
    subscribe: (key, sub, handler) => {
      if (key.venue === null) return polling.subscribe(key, sub, handler);
      const presence = watchHubBars(hub, { channel: "bars", venue: key.venue, symbol: key.symbol }, deps);
      const stop = switching<SeriesKey, SubEvent>({ request: key, sub, symbol: key.symbol, carries: true, direct: bars, fallback: polling, kinds: barKinds, engine: { presence, wants: NO_SEATS }, deps, priority: WANT_PRIORITY.bars, handler });
      return () => {
        stop();
        presence.stop();
      };
    },
  };
}

export interface DirectQuoteSubscribeOptions {
  readonly priority?: WantPriority;
  readonly tier?: QuoteTier;
}

export interface DirectQuoteSource {
  subscribe(ref: StreamRef, handler: (event: HubEvent) => void, options?: DirectQuoteSubscribeOptions): () => void;
}

export function directQuoteSource(
  engine: DirectEngine,
  fallback: Pick<HubFeed, "subscribe"> | null,
  deps: RouterDeps = browserRouterDeps,
): DirectQuoteSource {
  const direct = hubSource(engine.feed);
  return {
    subscribe: (ref, handler, options) => {
      const subscribeOptions: SubscribeOptions | undefined = options?.tier !== undefined ? { tier: options.tier } : undefined;
      const fallbackSource = fallback === null ? unsupportedSource : hubSource(fallback, subscribeOptions);
      return switching<StreamRef, HubEvent>({
        request: ref,
        sub: "",
        symbol: ref.symbol,
        carries: ref.channel === "quote" || ref.channel === "expected",
        direct,
        fallback: fallbackSource,
        limited: limitedQuoteSource,
        kinds: quoteKinds,
        engine,
        deps,
        priority: options?.priority ?? WANT_PRIORITY.watch,
        handler,
      });
    },
  };
}
