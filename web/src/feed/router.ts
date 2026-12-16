import type { FeedRequest, FeedEvent, SubEvent } from "./marketSocket";
import type { SeriesKey } from "../api/bars";
import { openDirectDayTape } from "../api/userData";
import type { HubFeed } from "./client";
import { type BarRoute, type FeedRoute, hubAfterHoursRoute, hubBarRoute, hubFeedRoute, isDayPeriod, periodMinutes } from "./hubRoutes";
import { pastSeed, serverPastBars, shareMainLoadsWithSeeds, type PastBars } from "./direct/pastBars";
import { keptWhileHidden, type HubEvent, type QuoteTier, type StreamRef, type SubscribeOptions } from "./protocol";
import { type SeatWants, WANT_PRIORITY, type WantPriority } from "./seats";

export const HANDOVER_MAX_MS = 2_000;
export const UPGRADE_HYSTERESIS_MS = 5_000;

export interface PresenceView {
  direct(symbol: string): boolean;
  subscribe(listener: () => void): () => void;
}

export interface DirectEngine {
  readonly feed: Pick<HubFeed, "subscribe">;
  readonly presence: PresenceView;
  readonly wants: SeatWants;
}

export interface RouterDeps {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export const browserRouterDeps: RouterDeps = { now: () => Date.now(), setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };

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
}

interface Tap<Event> {
  event(event: Event): void;
  close(): void;
}

interface Handle<Event> {
  readonly which: "direct" | "fallback";
  readonly buffer: Event[];
  lost: Event | null;
  stop: () => void;
}

type HandoverTrigger = "data" | "subscribed";

interface Switching<Request, Event> {
  readonly request: Request;
  readonly sub: string;
  readonly symbol: string;
  readonly carries: boolean;
  readonly handover: HandoverTrigger;
  readonly direct: Source<Request, Event>;
  readonly fallback: Source<Request, Event>;
  readonly kinds: EventKinds<Event>;
  readonly engine: DirectEngine;
  readonly deps: RouterDeps;
  readonly priority: WantPriority;
  readonly keepHidden?: boolean;
  readonly handler: (event: Event) => void;
  readonly directTap?: () => Tap<Event>;
}

function switching<Request, Event>(o: Switching<Request, Event>): () => void {
  const { kinds, deps } = o;
  const isLost = (event: Event): boolean => kinds.linkDown(event) || kinds.rejected(event);
  const releaseWant = o.carries ? o.engine.wants.add(o.symbol, o.priority, o.keepHidden ? { keepHidden: true } : undefined) : () => {};
  let awaitingDirectDrop = false;
  const markDirectLost = (): void => {
    awaitingDirectDrop = o.engine.presence.direct(o.symbol);
  };
  const wantDirect = (): boolean => o.carries && !awaitingDirectDrop && o.engine.presence.direct(o.symbol);
  let closed = false;
  let delivered = false;
  let reportedDown = false;
  let reportedRejected = false;
  let lastUpgradeAt = Number.NEGATIVE_INFINITY;
  let active: Handle<Event>;
  let pending: Handle<Event> | null = null;
  let handoverTimer: unknown = null;
  let evalTimer: unknown = null;
  let tap: Tap<Event> | null = null;

  const retap = (): void => {
    if (!closed && active.which === "direct") tap ??= o.directTap?.() ?? null;
    else {
      tap?.close();
      tap = null;
    }
  };

  const deliver = (event: Event): void => {
    if (kinds.subscribed(event) && delivered) {
      const again = kinds.again(event, { down: reportedDown, rejected: reportedRejected }, deps.now());
      reportedDown = false;
      reportedRejected = false;
      for (const next of again) o.handler(next);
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
    tap?.event(event);
    o.handler(event);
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

  const open = (which: "direct" | "fallback"): Handle<Event> => {
    const handle: Handle<Event> = { which, buffer: [], lost: null, stop: () => {} };
    if (pending === null && active === undefined) active = handle;
    else pending = handle;
    const source = which === "direct" ? o.direct : o.fallback;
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
    if (kinds.data(event) || kinds.rejected(event) || ((o.handover === "subscribed" || active.lost !== null) && kinds.subscribed(event))) handover();
  };

  const handover = (): void => {
    const next = pending;
    if (next === null) return;
    if (handoverTimer !== null) deps.clearTimer(handoverTimer);
    handoverTimer = null;
    const previous = active;
    active = next;
    pending = null;
    previous.stop();
    retap();
    if (next.buffer.length === 0 && previous.lost !== null) deliver(previous.lost);
    for (const event of next.buffer.splice(0)) deliver(event);
    evaluate();
  };

  const evaluate = (): void => {
    if (closed) return;
    if (awaitingDirectDrop && !o.engine.presence.direct(o.symbol)) awaitingDirectDrop = false;
    if (pending !== null) return;
    const which = wantDirect() ? "direct" : "fallback";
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

  const first = wantDirect() ? "direct" : "fallback";
  if (first === "direct") lastUpgradeAt = deps.now();
  open(first);
  retap();
  const stopPresence = o.engine.presence.subscribe(evaluate);

  return () => {
    if (closed) return;
    closed = true;
    retap();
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

const engineCarriesFeed = (request: FeedRequest): boolean => {
  if (request.kind === "program" || request.kind === "brokers") return true;
  return (request.kind === "trades" || request.kind === "book") && (request.venue ?? "combined") === "combined";
};

const APPEND_ONLY_FEEDS: ReadonlySet<FeedRequest["kind"]> = new Set(["trades", "program"]);

const feedHandover = (request: FeedRequest): HandoverTrigger => (APPEND_ONLY_FEEDS.has(request.kind) ? "subscribed" : "data");

const feedPriority = (request: FeedRequest): WantPriority => {
  if (request.kind === "book") return WANT_PRIORITY.book;
  if (request.kind === "trades") return WANT_PRIORITY.trades;
  return WANT_PRIORITY.other;
};

function dayTapeOf(request: FeedRequest): (() => Tap<FeedEvent>) | undefined {
  if (request.kind !== "trades" || (request.venue ?? "combined") !== "combined") return undefined;
  return () => {
    const tape = openDirectDayTape(request.symbol);
    return {
      event: (event) => {
        if (event.type === "feed_trades") tape.add(event.trades);
      },
      close: () => tape.close(),
    };
  };
}

const noFeedRoute: FeedRoute = { handles: () => true, subscribe: () => () => {} };

const splitsAfterHours = (request: FeedRequest): boolean => request.kind === "book" && request.venue === "krx";

function monotonicAfterHours(handler: (event: FeedEvent) => void): (event: FeedEvent) => void {
  let lastAt = Number.NEGATIVE_INFINITY;
  return (event) => {
    if (event.type === "feed_after_hours") {
      if (event.totals.t < lastAt) return;
      lastAt = event.totals.t;
    }
    handler(event);
  };
}

export function directFeedRoute(engine: DirectEngine, fallback: FeedRoute, deps: RouterDeps = browserRouterDeps, hub: Pick<HubFeed, "subscribe"> | null = null): FeedRoute {
  const direct = hubFeedRoute(engine.feed);
  const directAfterHours = hubAfterHoursRoute(engine.feed);
  const hubAfterHours = hub === null ? noFeedRoute : hubAfterHoursRoute(hub);
  return {
    handles: () => true,
    subscribe: (request, sub, handler) => {
      if (!splitsAfterHours(request)) {
        return switching<FeedRequest, FeedEvent>({ request, sub, symbol: request.symbol, carries: direct.handles(request) && engineCarriesFeed(request), handover: feedHandover(request), direct, fallback, kinds: feedKinds, engine, deps, priority: feedPriority(request), keepHidden: keptWhileHidden(request.kind), handler, directTap: dayTapeOf(request) });
      }
      const guarded = monotonicAfterHours(handler);
      const stopBook = switching<FeedRequest, FeedEvent>({ request: { ...request, afterHoursElsewhere: true }, sub, symbol: request.symbol, carries: false, handover: "data", direct, fallback, kinds: feedKinds, engine, deps, priority: feedPriority(request), keepHidden: keptWhileHidden(request.kind), handler: guarded });
      const stopAfterHours = switching<FeedRequest, FeedEvent>({
        request,
        sub,
        symbol: request.symbol,
        carries: true,
        handover: "data",
        direct: directAfterHours,
        fallback: hubAfterHours,
        kinds: feedKinds,
        engine,
        deps,
        priority: WANT_PRIORITY.book,
        keepHidden: keptWhileHidden(request.kind),
        handler: (event) => {
          if (event.type === "feed_after_hours") guarded(event);
        },
      });
      return () => {
        stopBook();
        stopAfterHours();
      };
    },
  };
}

export function directBarRoute(engine: DirectEngine, fallback: BarRoute, past: PastBars = serverPastBars, deps: RouterDeps = browserRouterDeps): BarRoute {
  shareMainLoadsWithSeeds();
  const direct = hubBarRoute(engine.feed, pastSeed(past), deps.now, past);
  const carries = (key: SeriesKey): boolean => key.venue === "combined" && (periodMinutes(key.period) !== null || isDayPeriod(key.period));
  return {
    handles: () => true,
    subscribe: (key, sub, handler) =>
      switching<SeriesKey, SubEvent>({ request: key, sub, symbol: key.symbol, carries: carries(key) && direct.handles(key), handover: "data", direct, fallback, kinds: barKinds, engine, deps, priority: WANT_PRIORITY.bars, handler }),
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
        carries: ref.channel === "quote" || (ref.channel === "index" && ref.venue === "combined"),
        handover: "data",
        direct,
        fallback: fallbackSource,
        kinds: quoteKinds,
        engine,
        deps,
        priority: options?.priority ?? WANT_PRIORITY.watch,
        handler,
      });
    },
  };
}
