import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { SeriesKey } from "../api/bars";
import { type BarRoute, bucketOf, isDayPeriod, periodMinutes, periodStartMs, UNSEQUENCED_HUB_BAR } from "../feed/hubRoutes";
import type { SubEvent } from "../feed/marketSocket";
import type { HubEvent, StreamRef } from "../feed/protocol";
import type { DirectQuoteSubscribeOptions } from "../feed/router";
import { WANT_PRIORITY } from "../feed/seats";
import { isIndexCode } from "../lib/symbol";
import { isRegularHours } from "../lib/time";
import { barPollMs, browserPollDeps, latestBarsPath, type PollDeps, PUBLIC_MINUTE_BAR_POLL_MS, type RestPoll, sameBar, startRestPoll } from "./restFeeds";

export const INDEX_LIVE_POLL_MS = 30_000;
export const INDEX_LIVE_QUIET_MS = 10_000;
export const INDEX_REPLACE_MIN_MS = 5 * 60_000;
export const REST_BAR_LAG_MS = 10_000;
export const REST_BAR_CLOSE_MS = 3_000;

export interface IndexTick {
  readonly atMs: number;
  readonly level: number;
}

export interface LiveIndexSource {
  subscribe(ref: StreamRef, handler: (event: HubEvent) => void, options?: DirectQuoteSubscribeOptions): () => void;
}

const withTicks = (official: Bar, ticks: readonly IndexTick[]): Bar =>
  ticks.reduce((bar, { level }) => ({ ...bar, h: Math.max(bar.h, level), l: Math.min(bar.l, level), c: level }), official);

const flatBar = (t: UnixSeconds, level: number): Bar => ({ t, o: level, h: level, l: level, c: level, v: 0 });

export class IndexBarEvents {
  private opened = false;
  private current: Bar | null = null;
  private closedT: UnixSeconds = Number.NEGATIVE_INFINITY;
  private seenByRestMs = Number.NEGATIVE_INFINITY;
  private lastTickMs = Number.NEGATIVE_INFINITY;
  private ticks: IndexTick[] = [];
  private readonly unverified = new Map<UnixSeconds, Bar>();
  private wrongFrom: UnixSeconds | null = null;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey,
    private readonly deliver: (event: SubEvent) => void,
  ) {}

  get isOpened(): boolean {
    return this.opened;
  }

  get needsReplace(): boolean {
    return this.wrongFrom !== null;
  }

  page(page: BarsPage, askedAtMs: number): void {
    this.verify(page.bars);
    this.seenByRestMs = Math.max(this.seenByRestMs, askedAtMs - REST_BAR_LAG_MS);
    this.ticks = this.ticks.filter((tick) => tick.atMs > this.seenByRestMs);
    const official = page.current;
    const held = this.current;
    if (held !== null) {
      const closed = page.bars.filter((bar) => bar.t >= held.t && (official === null || bar.t < official.t));
      const passed = closed.length > 0 || (official !== null && official.t > held.t);
      if (!passed && official?.t !== held.t) return;
      if (passed) {
        if (closed[0]?.t === held.t) for (const bar of closed) this.confirm(bar);
        else this.refetch("gap_filled", held.t);
        this.current = null;
      }
    }
    const newestClosed = page.bars.at(-1);
    if (newestClosed !== undefined) this.closedT = Math.max(this.closedT, newestClosed.t);
    if (official !== null && official.t > this.closedT) {
      const next = withTicks(official, this.ticks.filter((tick) => this.startOf(tick) === official.t));
      if (this.opened && !sameBar(next, this.current)) this.show(next);
      this.current = next;
    }
    if (!this.opened) {
      this.opened = true;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current: this.current });
    }
    const pending = this.ticks.filter((tick) => this.startOf(tick) > (this.current?.t ?? this.closedT));
    for (const tick of pending) this.advance(tick);
  }

  tick(tick: IndexTick): void {
    if (tick.atMs < this.lastTickMs || tick.atMs <= this.seenByRestMs) return;
    this.lastTickMs = tick.atMs;
    this.ticks.push(tick);
    if (this.opened) this.advance(tick);
  }

  replace(): void {
    const from = this.wrongFrom;
    if (from === null) return;
    this.wrongFrom = null;
    this.refetch("replaced", from);
    for (const bar of this.unverified.values()) this.confirm(bar);
    if (this.current !== null) this.show(this.current);
  }

  private advance(tick: IndexTick): void {
    const start = this.startOf(tick);
    if (start <= this.closedT) return;
    const held = this.current;
    if (held !== null && start < held.t) return;
    if (held !== null && start === held.t) return this.show(withTicks(held, [tick]));
    if (!isRegularHours(isDayPeriod(this.key.period) ? Math.floor(tick.atMs / 1000) : start)) return;
    if (held !== null) this.close(held, start, tick.atMs);
    this.ticks = this.ticks.filter((kept) => this.startOf(kept) >= start);
    this.show(flatBar(start, tick.level));
  }

  private close(held: Bar, nextStart: UnixSeconds, atMs: number): void {
    const minutes = periodMinutes(this.key.period);
    this.closedT = held.t;
    if (minutes !== null && nextStart - held.t > minutes * 60) {
      if (atMs - nextStart * 1000 < REST_BAR_CLOSE_MS) this.wrongFrom = Math.min(this.wrongFrom ?? held.t, held.t);
      return this.refetch("gap_filled", held.t);
    }
    this.unverified.set(held.t, held);
    this.confirm(held);
  }

  private verify(officials: readonly Bar[]): void {
    const oldest = officials[0];
    if (oldest === undefined) return;
    for (const [t, shown] of this.unverified) {
      const official = officials.find((bar) => bar.t === t);
      if (official === undefined && t >= oldest.t) continue;
      this.unverified.delete(t);
      if (official === undefined || !sameBar(official, shown)) this.wrongFrom = Math.min(this.wrongFrom ?? t, t);
    }
  }

  private refetch(reason: "gap_filled" | "replaced", from: UnixSeconds): void {
    for (const t of [...this.unverified.keys()]) if (t < this.closedT) this.unverified.delete(t);
    this.deliver({ type: "reload", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, reason, from });
  }

  private confirm(bar: Bar): void {
    this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
  }

  private show(bar: Bar): void {
    this.current = bar;
    this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
  }

  private startOf(tick: IndexTick): UnixSeconds {
    const { period } = this.key;
    return (isDayPeriod(period) ? periodStartMs(period, tick.atMs) : bucketOf(tick.atMs, periodMinutes(period) ?? 1)) / 1000;
  }
}

function followIndexBars(live: LiveIndexSource, deps: PollDeps, key: SeriesKey, sub: string, handler: (event: SubEvent) => void): () => void {
  const events = new IndexBarEvents(sub, key, handler);
  const path = latestBarsPath(key);
  const restMs = barPollMs(key);
  const followedAtMs = deps.nowMs();
  let heardAtMs = Number.NEGATIVE_INFINITY;
  let heardBefore = false;
  let liveSinceMs = followedAtMs;
  let seenByRestMs = followedAtMs;
  let quietTimer: unknown = null;
  let replacedAtMs = Number.NEGATIVE_INFINITY;
  let replaceTimer: unknown = null;
  let pacedLive = false;
  let poll: RestPoll | null = null;

  const isLive = (): boolean => deps.nowMs() - heardAtMs < INDEX_LIVE_QUIET_MS;
  const paceMs = (): number => {
    pacedLive = isLive() && seenByRestMs >= liveSinceMs;
    if (!events.isOpened) return 0;
    if (!pacedLive) return isLive() ? Math.min(restMs, PUBLIC_MINUTE_BAR_POLL_MS) : restMs;
    return replaceTimer === null ? INDEX_LIVE_POLL_MS : 2 * INDEX_LIVE_POLL_MS;
  };
  const replaceLater = (): void => {
    if (!events.needsReplace || replaceTimer !== null || deps.nowMs() - replacedAtMs < INDEX_REPLACE_MIN_MS) return;
    replaceTimer = deps.set(() => {
      replaceTimer = null;
      replacedAtMs = deps.nowMs();
      events.replace();
    }, INDEX_LIVE_POLL_MS);
  };
  const watchQuiet = (): void => {
    quietTimer = deps.set(() => {
      quietTimer = null;
      if (isLive()) watchQuiet();
      else if (pacedLive) poll?.repace();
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
    if (pacedLive) poll?.repace();
  };

  const unfollow = live.subscribe({ channel: "index", venue: "combined", symbol: key.symbol }, (event) => {
    if (event.type === "rejected" || (event.type === "link" && !event.live)) return lost();
    if (event.type !== "frame" || event.frame.body.channel !== "index") return;
    const { atMs, levelCenti } = event.frame.body.data;
    heard();
    events.tick({ atMs, level: levelCenti / 100 });
    if (!pacedLive && events.isOpened) poll?.repace();
  }, { priority: WANT_PRIORITY.bars });
  const close = (): void => {
    unfollow();
    if (replaceTimer !== null) deps.clear(replaceTimer);
    replaceTimer = null;
    if (quietTimer !== null) deps.clear(quietTimer);
    quietTimer = null;
  };
  poll = startRestPoll<BarsPage>(deps, {
    path: () => path,
    shareKey: path,
    intervalMs: restMs,
    paceMs,
    receive: (page, askedAtMs, replayed) => {
      if (replayed && deps.nowMs() - askedAtMs > restMs) return poll?.repace();
      seenByRestMs = askedAtMs;
      events.page(page, askedAtMs);
      replaceLater();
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
