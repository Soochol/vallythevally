import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { BrokerDay } from "../api/generated/BrokerDay";
import type { OrderBook } from "../api/generated/OrderBook";
import type { ProgramTradeTimeline } from "../api/generated/ProgramTradeTimeline";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { TradeTape } from "../api/generated/TradeTape";
import { effectiveRegularHours, type SeriesKey } from "../api/bars";
import { ApiRequestError, getJson } from "../api/http";
import type { FeedEvent, FeedRequest, SubEvent } from "../feed/marketSocket";
import { tradeHistoryPath } from "../feed/tradeTape";
import { isDayPeriod, UNSEQUENCED_HUB_BAR, type BarRoute, type FeedRoute } from "../feed/hubRoutes";
import { seriesKeptLive } from "../feed/keptLive";
import { kstDayStart, kstIsoDate } from "../lib/kst";
import { serverNow, useServerClock, wallNow } from "../api/serverClock";
import { barSettledAtMs, sameBar, samePrices } from "../lib/barClose";
import { BACKOFF_STEPS_MS, retryDelayMs } from "../lib/backoff";
import { afterHoursOf, bookOf, inTimeOrder, nextProgramRows, nextTrades, tradesOf, type ProgramCursor, type TradeCursor } from "./restFrames";

export const PUBLIC_MINUTE_BAR_POLL_MS = 5_000;
export const PUBLIC_DAY_BAR_POLL_MS = 30_000;
export const PUBLIC_RETRY_MS = BACKOFF_STEPS_MS[0]!;
export const PUBLIC_TRADES_POLL_MS = 3_000;
const PUBLIC_BOOK_POLL_MS = 5_000;
const PUBLIC_PROGRAM_POLL_MS = 10_000;
const PUBLIC_BROKERS_POLL_MS = 5_000;

export interface PollDeps {
  readonly set: (run: () => void, delayMs: number) => unknown;
  readonly clear: (handle: unknown) => void;
  readonly hidden: () => boolean;
  readonly nowMs: () => number;
  readonly wallMs?: () => number;
  readonly getJson: <T>(path: string, signal: AbortSignal) => Promise<T>;
  readonly random?: () => number;
}

export const browserPollDeps: PollDeps = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  hidden: () => document.visibilityState === "hidden",
  nowMs: () => serverNow(useServerClock.getState().serverTimeOrigin),
  wallMs: wallNow,
  getJson: (path, signal) => getJson(path, signal),
};

export interface PollSpec<T> {
  readonly path: () => string;
  readonly intervalMs: number;
  readonly nextAskMs?: (sinceMs: number) => number;
  readonly shareKey?: string;
  readonly receive: (reply: T, askedAtMs: number, replayed: boolean) => void;
  readonly stop: (code: SubErrorCode) => void;
  readonly link?: (live: boolean, at: number) => void;
  readonly keepsWhileHidden?: () => boolean;
}

function terminalError(error: unknown): SubErrorCode | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code === "unknown_symbol") return "unknown_symbol";
  if (error.code === "bad_request" || error.code === "not_found") return "bad_request";
  return null;
}

const nowSeconds = (deps: PollDeps): number => Math.floor(deps.nowMs() / 1000);

export interface RestPoll {
  readonly stop: () => void;
  readonly repace: () => void;
}

interface Shared {
  readonly members: Set<PollSpec<unknown>>;
  last: { readonly reply: unknown; readonly askedAtMs: number } | null;
  down: boolean;
  repace: () => void;
  close: () => void;
}

interface Cooldown {
  readonly failures: number;
  readonly untilMs: number;
}

interface PollBook {
  readonly shared: Map<string, Shared>;
  readonly cooldowns: Map<string, Cooldown>;
}

const pollBooks = new WeakMap<PollDeps, PollBook>();
const COOLDOWN_MEMORY_MS = BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1]! * 2;

function openShared(deps: PollDeps, first: PollSpec<unknown>, forget: () => void, cooldown: Cooldown | null, remember: (cooldown: Cooldown | null) => void): Shared {
  const random = deps.random ?? Math.random;
  const shared: Shared = { members: new Set(), last: null, down: false, repace: () => {}, close: () => {} };
  let closed = false;
  let attempted = false;
  let failures = cooldown?.failures ?? 0;
  let timer: unknown = null;
  let abort: AbortController | null = null;
  let waitingSinceMs: number | null = null;
  const nextAskMs = (sinceMs: number) => Math.min(...[...shared.members].map((member) => member.nextAskMs?.(sinceMs) ?? sinceMs + member.intervalMs));
  const waitUntil = (askMs: number) => {
    if (timer !== null) deps.clear(timer);
    timer = Number.isFinite(askMs) ? deps.set(() => void poll(), Math.max(0, askMs - deps.nowMs())) : null;
  };
  const schedule = (askMs: (nowMs: number) => number) => {
    if (closed) return;
    waitingSinceMs = deps.nowMs();
    waitUntil(askMs(waitingSinceMs));
  };
  const poll = async (): Promise<void> => {
    timer = null;
    waitingSinceMs = null;
    if (closed) return;
    if (attempted && deps.hidden() && ![...shared.members].some((member) => member.keepsWhileHidden?.())) return schedule((nowMs) => Math.max(nowMs + first.intervalMs, nextAskMs(nowMs)));
    attempted = true;
    abort = new AbortController();
    const askedAtMs = deps.nowMs();
    let retryAtMs: number | null = null;
    try {
      const reply = await deps.getJson<unknown>(first.path(), abort.signal);
      if (closed) return;
      failures = 0;
      remember(null);
      shared.last = { reply, askedAtMs };
      if (shared.down) {
        shared.down = false;
        for (const member of [...shared.members]) member.link?.(true, nowSeconds(deps));
      }
      for (const member of [...shared.members]) member.receive(reply, askedAtMs, false);
    } catch (error) {
      if (closed) return;
      const terminal = terminalError(error);
      if (terminal !== null) {
        closed = true;
        forget();
        for (const member of [...shared.members]) member.stop(terminal);
        return;
      }
      failures += 1;
      if (!shared.down) {
        shared.down = true;
        for (const member of [...shared.members]) member.link?.(false, nowSeconds(deps));
      }
      const retryAt = error instanceof ApiRequestError ? error.retryAt : null;
      retryAtMs = deps.nowMs() + retryDelayMs(failures, retryAt, deps.nowMs(), random);
      remember({ failures, untilMs: retryAtMs });
    }
    abort = null;
    schedule((nowMs) => retryAtMs ?? nextAskMs(nowMs));
  };
  shared.repace = () => {
    if (closed || waitingSinceMs === null || failures > 0) return;
    waitUntil(nextAskMs(waitingSinceMs));
  };
  shared.close = () => {
    closed = true;
    forget();
    abort?.abort();
    if (timer !== null) deps.clear(timer);
    timer = null;
  };
  shared.members.add(first);
  if (cooldown !== null && cooldown.untilMs > deps.nowMs()) {
    shared.down = true;
    attempted = true;
    queueMicrotask(() => {
      if (!closed && shared.members.has(first)) first.link?.(false, nowSeconds(deps));
    });
    schedule(() => cooldown.untilMs);
  } else {
    void poll();
  }
  return shared;
}

export function startRestPoll<T>(deps: PollDeps, spec: PollSpec<T>): RestPoll {
  const member = spec as PollSpec<unknown>;
  const book = pollBooks.get(deps) ?? { shared: new Map<string, Shared>(), cooldowns: new Map<string, Cooldown>() };
  pollBooks.set(deps, book);
  const key = spec.shareKey === undefined ? null : `${spec.intervalMs}|${spec.shareKey}`;
  let shared = key === null ? undefined : book.shared.get(key);
  let joined = true;
  if (shared === undefined) {
    const recorded = key === null ? undefined : book.cooldowns.get(key);
    const cooldown = recorded !== undefined && deps.nowMs() - recorded.untilMs < COOLDOWN_MEMORY_MS ? recorded : null;
    const created = openShared(
      deps,
      member,
      () => {
        if (key !== null && book.shared.get(key) === created) book.shared.delete(key);
      },
      cooldown,
      (next) => {
        if (key === null) return;
        if (next === null) book.cooldowns.delete(key);
        else book.cooldowns.set(key, next);
      },
    );
    shared = created;
    if (key !== null) book.shared.set(key, created);
  } else {
    const existing = shared;
    existing.members.add(member);
    queueMicrotask(() => {
      if (!joined || !existing.members.has(member)) return;
      if (existing.last !== null) member.receive(existing.last.reply, existing.last.askedAtMs, true);
      if (existing.down) member.link?.(false, nowSeconds(deps));
    });
  }
  const owner = shared;
  return {
    stop: () => {
      joined = false;
      owner.members.delete(member);
      if (owner.members.size === 0) owner.close();
    },
    repace: () => owner.repace(),
  };
}

export function latestBarsPath(key: SeriesKey): string {
  const params = new URLSearchParams({ symbol: key.symbol, period: key.period, limit: "2" });
  if (key.venue !== null) params.set("venue", key.venue);
  if (effectiveRegularHours(key.venue, Boolean(key.regularHours))) params.set("regular", "1");
  return `/api/bars?${params}`;
}

export const barPollMs = (key: SeriesKey): number => (isDayPeriod(key.period) ? PUBLIC_DAY_BAR_POLL_MS : PUBLIC_MINUTE_BAR_POLL_MS);

function barSpec(sub: string, key: SeriesKey, deliver: (event: SubEvent) => void): PollSpec<BarsPage> {
  let subscribed = false;
  let sent: Bar | null = null;
  const path = latestBarsPath(key);
  const unsettled = new Map<number, Bar>();
  let newestClosedT = Number.NEGATIVE_INFINITY;
  const confirm = (bar: Bar, complete: boolean) => deliver({ type: "confirmed", sub, seq: UNSEQUENCED_HUB_BAR, bar, ...(complete ? {} : { incomplete: true }) });
  const reload = (reason: "gap_filled" | "replaced", from: number) => deliver({ type: "reload", sub, seq: UNSEQUENCED_HUB_BAR, reason, from });
  const settle = (page: BarsPage, askedAtMs: number) => {
    for (const [t, shown] of unsettled) {
      if (askedAtMs < barSettledAtMs(t, key.period)) continue;
      const official = page.bars.find((bar) => bar.t === t);
      const passed = (page.bars[0]?.t ?? Number.NEGATIVE_INFINITY) > t;
      if (official === undefined && !passed) continue;
      unsettled.delete(t);
      if (official !== undefined && (t === newestClosedT || samePrices(official, shown))) confirm(official, true);
      else reload("replaced", t);
    }
  };
  return {
    path: () => path,
    shareKey: path,
    intervalMs: barPollMs(key),
    keepsWhileHidden: () => seriesKeptLive(key),
    stop: (code) => deliver({ type: "sub_error", sub, code }),
    receive: (page, askedAtMs) => {
      const current = page.current;
      if (!subscribed) {
        subscribed = true;
        sent = current;
        deliver({ type: "subscribed", sub, seq: UNSEQUENCED_HUB_BAR, current });
        return;
      }
      settle(page, askedAtMs);
      const previous = sent;
      const closed = previous === null ? [] : page.bars.filter((bar) => bar.t >= previous.t && (current === null || bar.t < current.t));
      if (previous !== null && closed.length > 0) {
        if (closed[0]!.t === previous.t)
          for (const bar of closed) {
            const complete = askedAtMs >= barSettledAtMs(bar.t, key.period);
            if (!complete) unsettled.set(bar.t, bar);
            newestClosedT = bar.t;
            confirm(bar, complete);
          }
        else {
          unsettled.clear();
          reload("gap_filled", previous.t);
        }
        sent = null;
      } else if (previous !== null && current !== null && current.t > previous.t) {
        unsettled.clear();
        reload("gap_filled", previous.t);
        sent = null;
      }
      if (current === null || sameBar(current, sent)) return;
      sent = current;
      deliver({ type: "bar", sub, seq: UNSEQUENCED_HUB_BAR, bar: current });
    },
  };
}

export function restBarRoute(deps: PollDeps = browserPollDeps): BarRoute {
  return {
    handles: () => true,
    subscribe: (key, sub, handler) => startRestPoll(deps, barSpec(sub, key, handler)).stop,
  };
}

type FeedStart = (deps: PollDeps) => () => void;

interface FeedContext {
  readonly sub: string;
  readonly request: FeedRequest;
  readonly deliver: (event: FeedEvent) => void;
}

function feedSpec<T>(context: FeedContext, intervalMs: number, path: (deps: PollDeps) => string, receive: (reply: T, deps: PollDeps) => void, shared = true): FeedStart {
  const { sub, deliver } = context;
  return (deps) =>
    startRestPoll<T>(deps, {
      path: () => path(deps),
      shareKey: shared ? path(deps) : undefined,
      intervalMs,
      receive: (reply) => receive(reply, deps),
      stop: (code) => deliver({ type: "sub_error", sub, code }),
      link: (live, at) => deliver({ type: "feed_link", sub, live, at }),
    }).stop;
}

const symbolPath = (request: FeedRequest, rest: string): string => `/api/symbols/${encodeURIComponent(request.symbol)}/${rest}`;

const dayStartOf = (deps: PollDeps): number => kstDayStart(nowSeconds(deps));

function tradesStart(context: FeedContext): FeedStart {
  const venue = context.request.venue ?? "combined";
  let cursor: TradeCursor | null = null;
  return feedSpec<TradeTape>(context, PUBLIC_TRADES_POLL_MS, () => tradeHistoryPath(context.request.symbol, venue), (tape, deps) => {
    const day = dayStartOf(deps);
    const next = nextTrades(tape.trades, cursor, day);
    cursor = next.cursor;
    if (next.fresh.length > 0) context.deliver({ type: "feed_trades", sub: context.sub, seq: UNSEQUENCED_HUB_BAR, trades: tradesOf(next.fresh, day, venue) });
  });
}

function bookStart(context: FeedContext): FeedStart {
  const venue = context.request.venue ?? "combined";
  return feedSpec<OrderBook>(context, PUBLIC_BOOK_POLL_MS, () => symbolPath(context.request, `order-book?venue=${venue}`), (book, deps) => {
    const day = dayStartOf(deps);
    context.deliver({ type: "feed_book", sub: context.sub, book: bookOf(book, day, nowSeconds(deps)) });
    const totals = afterHoursOf(book, day, nowSeconds(deps));
    if (totals !== null) context.deliver({ type: "feed_after_hours", sub: context.sub, totals });
  });
}

function programStart(context: FeedContext): FeedStart {
  let cursor: ProgramCursor | null = null;
  return feedSpec<ProgramTradeTimeline>(context, PUBLIC_PROGRAM_POLL_MS, () => symbolPath(context.request, "program-trades"), (timeline, deps) => {
    const next = nextProgramRows(timeline.points, timeline.date == null, cursor, dayStartOf(deps));
    cursor = next.cursor;
    for (const row of next.rows) context.deliver({ type: "feed_program", sub: context.sub, row });
  });
}

function brokersStart(context: FeedContext): FeedStart {
  let after: string | null = null;
  let date: string | null = null;
  return feedSpec<BrokerDay>(
    context,
    PUBLIC_BROKERS_POLL_MS,
    (deps) => {
      const today = kstIsoDate(nowSeconds(deps)).replaceAll("-", "");
      if (today !== date) after = null;
      date = today;
      const params = new URLSearchParams({ date: today });
      if (after) params.set("after", after);
      return symbolPath(context.request, `brokers?${params}`);
    },
    (day) => {
      if (day.reset && after !== null) context.deliver({ type: "resync" });
      after = day.cursor;
      for (const brokers of inTimeOrder(day.snapshots)) context.deliver({ type: "feed_brokers", sub: context.sub, brokers });
    },
    false,
  );
}

function feedStart(context: FeedContext): FeedStart | null {
  switch (context.request.kind) {
    case "trades":
      return tradesStart(context);
    case "book":
      return bookStart(context);
    case "program":
      return programStart(context);
    case "brokers":
      return brokersStart(context);
    case "micro":
      return null;
  }
}

export function restFeedRoute(deps: PollDeps = browserPollDeps): FeedRoute {
  return {
    handles: () => true,
    subscribe: (request, sub, handler) => {
      let open = true;
      let stop: (() => void) | null = null;
      const deliver = (event: FeedEvent) => {
        if (open) handler(event);
      };
      const start = feedStart({ sub, request, deliver });
      queueMicrotask(() => {
        if (!open) return;
        deliver({ type: "feed_subscribed", sub, kind: request.kind });
        stop = start?.(deps) ?? null;
      });
      return () => {
        open = false;
        stop?.();
      };
    },
  };
}

export function barRouteWithFallback(first: BarRoute | null, fallback: BarRoute): BarRoute {
  return {
    handles: () => true,
    subscribe: (key, sub, handler) => (first?.handles(key) ? first : fallback).subscribe(key, sub, handler),
  };
}

export function feedRouteWithFallback(first: FeedRoute | null, fallback: FeedRoute): FeedRoute {
  return {
    handles: () => true,
    subscribe: (request, sub, handler, continuity) => (first?.handles(request) ? first : fallback).subscribe(request, sub, handler, continuity),
  };
}
