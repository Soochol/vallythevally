import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import { fetchBarsPage, type BarsQuery, type SeriesKey } from "../api/bars";
import type { FeedEvent, FeedRequest, SubEvent } from "../api/socket";
import { isDayPeriod, UNSEQUENCED_HUB_BAR, type BarRoute, type FeedRoute } from "../feed/legacy";

export const PUBLIC_MINUTE_BAR_POLL_MS = 5_000;
export const PUBLIC_DAY_BAR_POLL_MS = 30_000;
export const PUBLIC_BAR_RETRY_MS = 15_000;
export const PUBLIC_BOOK_POLL_MS = 5_000;
export const PUBLIC_TRADES_POLL_MS = 3_000;
export const PUBLIC_PROGRAM_POLL_MS = 10_000;

type FetchPage = (query: BarsQuery, signal: AbortSignal) => Promise<BarsPage>;

export interface Timers {
  readonly set: (run: () => void, delayMs: number) => unknown;
  readonly clear: (handle: unknown) => void;
  readonly hidden: () => boolean;
}

const browserTimers: Timers = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  hidden: () => document.visibilityState === "hidden",
};

const sameBar = (a: Bar | null, b: Bar | null): boolean => a === b || (a !== null && b !== null && a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v);

export const barPollMs = (key: SeriesKey): number => (isDayPeriod(key.period) ? PUBLIC_DAY_BAR_POLL_MS : PUBLIC_MINUTE_BAR_POLL_MS);

export class RestBarEvents {
  private subscribed = false;
  private sent: Bar | null = null;
  private closed = false;
  private timer: unknown = null;
  private abort: AbortController | null = null;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey,
    private readonly deliver: (event: SubEvent) => void,
    private readonly fetchPage: FetchPage,
    private readonly timers: Timers,
  ) {}

  start(): void {
    void this.poll();
  }

  close(): void {
    this.closed = true;
    this.abort?.abort();
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  receive(page: BarsPage): void {
    const current = page.current;
    if (!this.subscribed) {
      this.subscribed = true;
      this.sent = current;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current });
      return;
    }
    if (current === null || sameBar(current, this.sent)) return;
    const previous = this.sent;
    if (previous !== null && current.t > previous.t) {
      const closed = page.bars.filter((bar) => bar.t >= previous.t && bar.t < current.t);
      if (closed[0]?.t === previous.t) for (const bar of closed) this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
      else this.deliver({ type: "reload", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, reason: "gap_filled", from: previous.t });
    }
    this.sent = current;
    this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: current });
  }

  private async poll(): Promise<void> {
    this.timer = null;
    if (this.closed) return;
    let delayMs = barPollMs(this.key);
    if (this.subscribed && this.timers.hidden()) {
      this.timer = this.timers.set(() => void this.poll(), delayMs);
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    try {
      this.receive(await this.fetchPage({ ...this.key, limit: 2 }, abort.signal));
    } catch {
      delayMs = PUBLIC_BAR_RETRY_MS;
    }
    if (this.closed) return;
    this.abort = null;
    this.timer = this.timers.set(() => void this.poll(), delayMs);
  }
}

export function restBarRoute(fetchPage: FetchPage = fetchBarsPage, timers: Timers = browserTimers): BarRoute {
  return {
    handles: () => true,
    subscribe: (key, sub, handler) => {
      const events = new RestBarEvents(sub, key, handler, fetchPage, timers);
      events.start();
      return () => events.close();
    },
  };
}

export function settledFeedRoute(): FeedRoute {
  return {
    handles: () => true,
    subscribe: (request: FeedRequest, sub: string, handler: (event: FeedEvent) => void) => {
      let open = true;
      queueMicrotask(() => {
        if (open) handler({ type: "feed_subscribed", sub, kind: request.kind });
      });
      return () => {
        open = false;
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
    subscribe: (request, sub, handler) => (first?.handles(request) ? first : fallback).subscribe(request, sub, handler),
  };
}
