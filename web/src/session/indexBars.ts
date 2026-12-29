import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { SeriesKey } from "../api/bars";
import { useServerCalendarStore } from "../api/serverMode";
import { wallNow } from "../api/serverClock";
import { barCheckSpreadMs, barClosesAt, MAX_TIMER_MS, REST_BAR_CLOSE_MS, REST_BAR_LAG_MS, sameBar } from "../lib/barClose";
import { withVolume } from "../lib/barTraded";
import { type BarRoute, bucketOf, isDayPeriod, periodStartMs } from "../feed/hubRoutes";
import { barOutput, type BarOutput, type PollRule, UNSEQUENCED_HUB_BAR, UnsettledBars } from "../feed/unsettledBars";
import { seriesKeptLive } from "../feed/keptLive";
import type { SubEvent } from "../feed/marketSocket";
import type { HubEvent, StreamRef } from "../feed/protocol";
import type { DirectQuoteSubscribeOptions } from "../feed/router";
import { WANT_PRIORITY } from "../feed/seats";
import { kstDay } from "../lib/kst";
import { type TradingHoursByDate, tradingHoursForTime } from "../lib/marketSession";
import { isIndexCode, minutePeriodMinutes } from "../lib/symbol";
import { isRegularTradeTime } from "../lib/time";
import { barPollMs, browserPollDeps, latestBarsPath, type PollDeps, PUBLIC_MINUTE_BAR_POLL_MS, type RestPoll, startRestPoll } from "./restFeeds";

export const INDEX_LIVE_QUIET_MS = 25_000;
export const INDEX_CHECK_SPREAD_MS = 3_000;
const TICKS_KEPT_MS = 60_000;

export interface IndexTick {
  readonly atMs: number;
  readonly level: number;
  readonly cumulativeVolume: number;
}

interface MeasuredTick {
  readonly atMs: number;
  readonly level: number;
  readonly traded: number;
  readonly continuous: boolean;
  readonly idle: boolean;
}

const INDEX_BAR_RULE: PollRule = {
  same: sameBar,
  leftBehind: (page, t) => (page.current?.t ?? page.bars.at(-1)?.t ?? Number.NEGATIVE_INFINITY) > t,
};

export interface LiveIndexSource {
  subscribe(ref: StreamRef, handler: (event: HubEvent) => void, options?: DirectQuoteSubscribeOptions): () => void;
}

const withTick = (bar: Bar, { level, traded }: MeasuredTick): Bar => ({ ...withVolume(bar, bar.v + traded), h: Math.max(bar.h, level), l: Math.min(bar.l, level), c: level });

export class IndexBarEvents {
  private opened = false;
  private current: Bar | null = null;
  private closedT: UnixSeconds = Number.NEGATIVE_INFINITY;
  private restSendsTraded = false;
  private seenByRestMs = Number.NEGATIVE_INFINITY;
  private last: IndexTick | null = null;
  private ticks: MeasuredTick[] = [];
  private readonly unsettled: UnsettledBars;
  private readonly output: BarOutput;
  private readonly openedAtMs: number;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey,
    private readonly deliver: (event: SubEvent) => void,
    private readonly getTradingHours: () => TradingHoursByDate = () => useServerCalendarStore.getState().tradingHours,
    private readonly wall: () => number = wallNow,
  ) {
    this.openedAtMs = wall();
    this.unsettled = new UnsettledBars(key.period, INDEX_BAR_RULE);
    this.output = barOutput(sub, deliver);
  }

  get isOpened(): boolean {
    return this.opened;
  }

  get checkAtMs(): number | null {
    return this.unsettled.nextCheckAtMs;
  }

  get lacksTraded(): boolean {
    const held = this.current;
    return isDayPeriod(this.key.period) && this.restSendsTraded && held !== null && held.t > this.closedT && held.a === undefined;
  }

  get closeAtMs(): number | null {
    const held = this.current;
    if (held === null || held.t <= this.closedT) return null;
    const closesAtMs = barClosesAt(held.t, this.key.period) * 1000;
    return closesAtMs > this.openedAtMs ? closesAtMs : null;
  }

  closeDue(): void {
    const held = this.current;
    const { closeAtMs } = this;
    if (held === null || closeAtMs === null || this.wall() < closeAtMs) return;
    this.closedT = held.t;
    this.unsettled.hold(held.t, held);
    this.output.confirmed(held, false);
  }

  page(page: BarsPage, askedAtMs: number): void {
    const newestClosed = page.bars.at(-1);
    if (newestClosed !== undefined) this.restSendsTraded = newestClosed.a !== undefined;
    const replacedFrom = this.verify(page, askedAtMs);
    this.seenByRestMs = Math.max(this.seenByRestMs, askedAtMs - REST_BAR_LAG_MS);
    this.ticks = this.ticks.filter((tick) => tick.atMs > this.seenByRestMs);
    const official = page.current;
    const held = this.current;
    if (held !== null) {
      const closed = page.bars.filter((bar) => bar.t >= held.t && (official === null || bar.t < official.t));
      const passed = closed.length > 0 || (official !== null && official.t > held.t);
      if (!passed && official?.t !== held.t) return this.replace(replacedFrom);
      if (passed) {
        if (closed[0]?.t === held.t) for (const bar of closed.filter((bar) => bar.t > this.closedT)) this.output.confirmed(bar, this.unsettled.holdUnlessSettled(bar, askedAtMs));
        else this.output.gapFilled(held.t);
        this.current = null;
      }
    }
    if (newestClosed !== undefined) this.closedT = Math.max(this.closedT, newestClosed.t);
    if (official !== null && official.t > this.closedT) {
      const next = this.follow(official, askedAtMs);
      if (this.opened && !sameBar(next, this.current)) this.show(next);
      this.current = next;
    }
    if (!this.opened) {
      this.opened = true;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current: this.current });
    }
    const pending = this.ticks.filter((tick) => this.startOf(tick) > (this.current?.t ?? this.closedT));
    for (const tick of pending) this.advance(tick);
    this.replace(replacedFrom);
  }

  tick(tick: IndexTick): void {
    if (this.last !== null && tick.atMs < this.last.atMs) return;
    const measured = this.measure(tick);
    this.last = tick;
    if (tick.atMs <= this.seenByRestMs) return;
    this.ticks = this.ticks.filter((kept) => kept.atMs > tick.atMs - TICKS_KEPT_MS);
    this.ticks.push(measured);
    if (this.opened) this.advance(measured);
  }

  private measure({ atMs, level, cumulativeVolume }: IndexTick): MeasuredTick {
    const { last } = this;
    if (last === null) return { atMs, level, traded: 0, continuous: false, idle: true };
    const sameDay = kstDay(atMs / 1000) === kstDay(last.atMs / 1000);
    const grown = cumulativeVolume - last.cumulativeVolume;
    if (!sameDay) return { atMs, level, traded: grown < 0 && isDayPeriod(this.key.period) ? cumulativeVolume : 0, continuous: true, idle: false };
    return { atMs, level, traded: Math.max(0, grown), continuous: atMs - last.atMs <= INDEX_LIVE_QUIET_MS, idle: grown === 0 && cumulativeVolume > 0 };
  }

  private follow(official: Bar, askedAtMs: number): Bar {
    const own = this.ticks.filter((tick) => this.startOf(tick) === official.t);
    const next = own.reduce((bar, tick) => withTick(bar, tick.atMs > askedAtMs ? tick : { ...tick, traded: 0 }), official);
    return this.current?.t === official.t ? withVolume(next, Math.max(next.v, this.current.v)) : next;
  }

  private advance(tick: MeasuredTick): void {
    const start = this.startOf(tick);
    if (start <= this.closedT) return;
    const held = this.current;
    if (held !== null && start < held.t) return;
    if (held !== null && start === held.t) return this.show(withTick(held, tick));
    const checkT = Math.floor(tick.atMs / 1000);
    if (tick.idle || !isRegularTradeTime(checkT, tradingHoursForTime(checkT, this.getTradingHours()))) return;
    if (held !== null) this.close(held, start, tick.atMs);
    const { level } = tick;
    this.show({ t: start, o: level, h: level, l: level, c: level, v: tick.continuous ? tick.traded : 0 });
  }

  private close(held: Bar, nextStart: UnixSeconds, atMs: number): void {
    const minutes = minutePeriodMinutes(this.key.period);
    const checkAtMs = nextStart * 1000 + REST_BAR_LAG_MS + REST_BAR_CLOSE_MS;
    if (minutes !== null && nextStart - held.t > minutes * 60) {
      this.closedT = nextStart - minutes * 60;
      this.unsettled.clear();
      if (atMs < checkAtMs) this.unsettled.hold(this.closedT, null, checkAtMs);
      return this.output.gapFilled(held.t);
    }
    if (held.t <= this.closedT) return;
    this.closedT = held.t;
    this.unsettled.hold(held.t, held, checkAtMs);
    this.output.confirmed(held, false);
  }

  private verify(page: BarsPage, askedAtMs: number): UnixSeconds | null {
    let replacedFrom: UnixSeconds | null = null;
    for (const verdict of this.unsettled.judge(page, askedAtMs, this.closedT)) {
      if (verdict.kind === "confirmed") this.output.confirmed(verdict.bar, true);
      else replacedFrom = Math.min(replacedFrom ?? verdict.from, verdict.from);
    }
    return replacedFrom;
  }

  private replace(from: UnixSeconds | null): void {
    if (from === null) return;
    this.output.replaced(from);
    for (const shown of this.unsettled.shownBars) this.output.confirmed(shown, false);
    if (this.current !== null && this.current.t > this.closedT) this.show(this.current);
  }

  private show(bar: Bar): void {
    this.current = bar;
    this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
  }

  private startOf(tick: { readonly atMs: number }): UnixSeconds {
    const { period } = this.key;
    return (isDayPeriod(period) ? periodStartMs(period, tick.atMs) : bucketOf(tick.atMs, minutePeriodMinutes(period) ?? 1)) / 1000;
  }
}

type AskPlan = { readonly kind: "open" | "poll" | "resume" | "settled" } | { readonly kind: "check"; readonly atMs: number };

function followIndexBars(live: LiveIndexSource, deps: PollDeps, key: SeriesKey, sub: string, handler: (event: SubEvent) => void): () => void {
  const wall = deps.wallMs ?? deps.nowMs;
  const events = new IndexBarEvents(sub, key, handler, undefined, wall);
  const path = latestBarsPath(key);
  const restMs = barPollMs(key);
  const spreadMs = Math.floor((deps.random ?? Math.random)() * barCheckSpreadMs(key.period, INDEX_CHECK_SPREAD_MS));
  const followedAtMs = deps.nowMs();
  let heardAtMs = Number.NEGATIVE_INFINITY;
  let heardBefore = false;
  let liveSinceMs = followedAtMs;
  let seenByRestMs = followedAtMs;
  let quietTimer: unknown = null;
  let closeTimer: { readonly atMs: number; readonly handle: unknown } | null = null;
  let planned: AskPlan = { kind: "open" };
  let poll: RestPoll | null = null;

  const isLive = (): boolean => deps.nowMs() - heardAtMs < INDEX_LIVE_QUIET_MS;
  const plan = (): AskPlan => {
    if (!events.isOpened) return { kind: "open" };
    if (!isLive()) return { kind: "poll" };
    if (seenByRestMs < liveSinceMs) return { kind: "resume" };
    const { checkAtMs } = events;
    if (checkAtMs !== null) return { kind: "check", atMs: checkAtMs + spreadMs };
    return { kind: events.lacksTraded ? "poll" : "settled" };
  };
  const nextAskMs = (sinceMs: number): number => {
    planned = plan();
    switch (planned.kind) {
      case "open":
        return sinceMs;
      case "poll":
        return sinceMs + restMs;
      case "resume":
        return sinceMs + Math.min(restMs, PUBLIC_MINUTE_BAR_POLL_MS);
      case "settled":
        return Number.POSITIVE_INFINITY;
      case "check":
        return Math.max(planned.atMs, sinceMs + PUBLIC_MINUTE_BAR_POLL_MS);
    }
  };
  const replan = (): void => {
    const next = plan();
    if (next.kind === planned.kind && (next.kind !== "check" || planned.kind !== "check" || next.atMs === planned.atMs)) return;
    poll?.repace();
  };
  const stopCloseTimer = (): void => {
    if (closeTimer !== null) deps.clear(closeTimer.handle);
    closeTimer = null;
  };
  const armClose = (): void => {
    const atMs = events.closeAtMs;
    if (atMs === null) return stopCloseTimer();
    const leftMs = atMs - wall();
    if (leftMs > 0 && closeTimer?.atMs === atMs) return;
    stopCloseTimer();
    if (leftMs <= 0) {
      events.closeDue();
      return replan();
    }
    const handle = deps.set(() => {
      closeTimer = null;
      armClose();
    }, Math.min(leftMs, MAX_TIMER_MS));
    closeTimer = { atMs, handle };
  };
  const watchQuiet = (): void => {
    quietTimer = deps.set(() => {
      quietTimer = null;
      if (isLive()) watchQuiet();
      else replan();
    }, heardAtMs + INDEX_LIVE_QUIET_MS - deps.nowMs());
  };
  const heard = (): void => {
    const nowMs = deps.nowMs();
    if (!isLive() && (heardBefore || nowMs - seenByRestMs > restMs)) liveSinceMs = nowMs;
    heardBefore = true;
    heardAtMs = nowMs;
    if (quietTimer === null) watchQuiet();
  };
  const lost = (): void => {
    heardAtMs = Number.NEGATIVE_INFINITY;
    replan();
  };

  const unfollow = live.subscribe({ channel: "index", venue: "combined", symbol: key.symbol }, (event) => {
    if (event.type === "rejected" || (event.type === "link" && !event.live)) return lost();
    if (event.type !== "frame" || event.frame.body.channel !== "index") return;
    const { atMs, levelCenti, cumulativeVolume } = event.frame.body.data;
    heard();
    events.tick({ atMs, level: levelCenti / 100, cumulativeVolume });
    if (!events.isOpened) return;
    armClose();
    replan();
  }, { priority: WANT_PRIORITY.bars });
  const close = (): void => {
    unfollow();
    if (quietTimer !== null) deps.clear(quietTimer);
    quietTimer = null;
    stopCloseTimer();
  };
  poll = startRestPoll<BarsPage>(deps, {
    path: () => path,
    shareKey: path,
    intervalMs: restMs,
    nextAskMs,
    keepsWhileHidden: () => seriesKeptLive(key),
    receive: (page, askedAtMs, replayed) => {
      if (replayed && deps.nowMs() - askedAtMs > restMs) return poll?.repace();
      seenByRestMs = askedAtMs;
      events.page(page, askedAtMs);
      armClose();
      if (replayed) poll?.repace();
    },
    stop: (code) => {
      close();
      handler({ type: "sub_error", sub, code });
    },
  });
  return () => {
    close();
    poll?.stop();
  };
}

export function indexBarRoute(live: LiveIndexSource, rest: BarRoute, deps: PollDeps = browserPollDeps): BarRoute {
  return {
    handles: (key) => rest.handles(key),
    subscribe: (key, sub, handler) => (isIndexCode(key.symbol) ? followIndexBars(live, deps, key, sub, handler) : rest.subscribe(key, sub, handler)),
  };
}
