import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { BrokerDay } from "../api/generated/BrokerDay";
import type { OrderBook } from "../api/generated/OrderBook";
import type { ProgramTradeTimeline } from "../api/generated/ProgramTradeTimeline";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { TradeTape } from "../api/generated/TradeTape";
import type { SeriesKey } from "../api/bars";
import { ApiRequestError, getJson } from "../api/http";
import type { FeedEvent, FeedRequest, SubEvent } from "../api/socket";
import { kstDayStart, kstIsoDate } from "../chart/time";
import { isDayPeriod, UNSEQUENCED_HUB_BAR, type BarRoute, type FeedRoute } from "../feed/legacy";
import { serverNow, useServerClock } from "../stores/serverClock";
import { bookOf, brokersAfter, freshPrints, programRowsAfter, tradesOf, type PrintMark, type ProgramMark } from "./restFrames";

export const PUBLIC_MINUTE_BAR_POLL_MS = 5_000;
export const PUBLIC_DAY_BAR_POLL_MS = 30_000;
export const PUBLIC_RETRY_MS = 15_000;
export const PUBLIC_BOOK_POLL_MS = 5_000;
export const PUBLIC_TRADES_POLL_MS = 3_000;
export const PUBLIC_PROGRAM_POLL_MS = 10_000;
export const PUBLIC_BROKERS_POLL_MS = 5_000;

export interface PollDeps {
  readonly set: (run: () => void, delayMs: number) => unknown;
  readonly clear: (handle: unknown) => void;
  readonly hidden: () => boolean;
  readonly nowMs: () => number;
  readonly getJson: <T>(path: string, signal: AbortSignal) => Promise<T>;
}

export const browserPollDeps: PollDeps = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  hidden: () => document.visibilityState === "hidden",
  nowMs: () => serverNow(useServerClock.getState().serverTimeOrigin),
  getJson: (path, signal) => getJson(path, signal),
};

export function terminalError(error: unknown): SubErrorCode | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code === "unknown_symbol") return "unknown_symbol";
  if (error.code === "bad_request" || error.code === "not_found") return "bad_request";
  return null;
}

abstract class RestPoll<T> {
  private closed = false;
  private attempted = false;
  private down = false;
  private timer: unknown = null;
  private abort: AbortController | null = null;

  constructor(protected readonly deps: PollDeps) {}

  start(): void {
    void this.poll();
  }

  close(): void {
    this.closed = true;
    this.abort?.abort();
    if (this.timer !== null) this.deps.clear(this.timer);
    this.timer = null;
  }

  protected nowSeconds(): number {
    return Math.floor(this.deps.nowMs() / 1000);
  }

  protected abstract intervalMs(): number;
  protected abstract path(): string;
  protected abstract receive(reply: T): void;
  protected abstract stopWith(code: SubErrorCode): void;
  protected abstract linkChanged(live: boolean, at: number): void;

  private async poll(): Promise<void> {
    this.timer = null;
    if (this.closed) return;
    if (this.attempted && this.deps.hidden()) return this.schedule(this.intervalMs());
    this.attempted = true;
    const abort = new AbortController();
    this.abort = abort;
    let delayMs = this.intervalMs();
    try {
      const reply = await this.deps.getJson<T>(this.path(), abort.signal);
      if (this.closed) return;
      if (this.down) {
        this.down = false;
        this.linkChanged(true, this.nowSeconds());
      }
      this.receive(reply);
    } catch (error) {
      if (this.closed) return;
      const terminal = terminalError(error);
      if (terminal !== null) {
        this.closed = true;
        return this.stopWith(terminal);
      }
      if (!this.down) {
        this.down = true;
        this.linkChanged(false, this.nowSeconds());
      }
      delayMs = PUBLIC_RETRY_MS;
    }
    this.abort = null;
    this.schedule(delayMs);
  }

  private schedule(delayMs: number): void {
    if (!this.closed) this.timer = this.deps.set(() => void this.poll(), delayMs);
  }
}

const sameBar = (a: Bar | null, b: Bar | null): boolean => a === b || (a !== null && b !== null && a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v);

export const barPollMs = (key: SeriesKey): number => (isDayPeriod(key.period) ? PUBLIC_DAY_BAR_POLL_MS : PUBLIC_MINUTE_BAR_POLL_MS);

export class RestBarEvents extends RestPoll<BarsPage> {
  private subscribed = false;
  private sent: Bar | null = null;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey,
    private readonly deliver: (event: SubEvent) => void,
    deps: PollDeps,
  ) {
    super(deps);
  }

  protected intervalMs(): number {
    return barPollMs(this.key);
  }

  protected path(): string {
    const params = new URLSearchParams({ symbol: this.key.symbol, period: this.key.period, limit: "2" });
    if (this.key.venue !== null) params.set("venue", this.key.venue);
    return `/api/bars?${params}`;
  }

  protected stopWith(code: SubErrorCode): void {
    this.deliver({ type: "sub_error", sub: this.sub, code });
  }

  protected linkChanged(): void {}

  protected receive(page: BarsPage): void {
    const current = page.current;
    if (!this.subscribed) {
      this.subscribed = true;
      this.sent = current;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current });
      return;
    }
    const previous = this.sent;
    if (previous !== null && (current === null || current.t > previous.t)) {
      const closed = page.bars.filter((bar) => bar.t >= previous.t && (current === null || bar.t < current.t));
      if (closed[0]?.t === previous.t) {
        for (const bar of closed) this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
        this.sent = null;
      } else if (current !== null) {
        this.deliver({ type: "reload", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, reason: "gap_filled", from: previous.t });
        this.sent = null;
      }
    }
    if (current === null || sameBar(current, this.sent)) return;
    this.sent = current;
    this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: current });
  }
}

export function restBarRoute(deps: PollDeps = browserPollDeps): BarRoute {
  return {
    handles: () => true,
    subscribe: (key, sub, handler) => {
      const events = new RestBarEvents(sub, key, handler, deps);
      events.start();
      return () => events.close();
    },
  };
}

abstract class FeedPoll<T> extends RestPoll<T> {
  constructor(
    protected readonly sub: string,
    protected readonly request: FeedRequest,
    protected readonly deliver: (event: FeedEvent) => void,
    deps: PollDeps,
  ) {
    super(deps);
  }

  protected stopWith(code: SubErrorCode): void {
    this.deliver({ type: "sub_error", sub: this.sub, code });
  }

  protected linkChanged(live: boolean, at: number): void {
    this.deliver({ type: "feed_link", sub: this.sub, live, at });
  }

  protected symbolPath(rest: string): string {
    return `/api/symbols/${encodeURIComponent(this.request.symbol)}/${rest}`;
  }

  protected dayStart(): number {
    return kstDayStart(this.nowSeconds());
  }
}

class TradesPoll extends FeedPoll<TradeTape> {
  private mark: PrintMark | null = null;
  private delivered = false;

  protected intervalMs(): number {
    return PUBLIC_TRADES_POLL_MS;
  }

  protected path(): string {
    return this.symbolPath(`trades?venue=${this.request.venue ?? "combined"}&pages=1`);
  }

  protected receive(tape: TradeTape): void {
    const day = this.dayStart();
    if (this.mark === null || this.mark.day !== day) {
      this.mark = freshPrints(tape.trades, null, day, false).mark;
      this.delivered = false;
      return;
    }
    const { fresh, mark } = freshPrints(tape.trades, this.mark, day, !this.delivered);
    this.mark = mark;
    if (fresh.length === 0) return;
    this.delivered = true;
    this.deliver({ type: "feed_trades", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, trades: tradesOf(fresh, day, this.request.venue ?? "combined") });
  }
}

class BookPoll extends FeedPoll<OrderBook> {
  protected intervalMs(): number {
    return PUBLIC_BOOK_POLL_MS;
  }

  protected path(): string {
    return this.symbolPath(`order-book?venue=${this.request.venue ?? "combined"}`);
  }

  protected receive(book: OrderBook): void {
    this.deliver({ type: "feed_book", sub: this.sub, book: bookOf(book, this.dayStart(), this.nowSeconds()) });
  }
}

class ProgramPoll extends FeedPoll<ProgramTradeTimeline> {
  private mark: ProgramMark | null = null;

  protected intervalMs(): number {
    return PUBLIC_PROGRAM_POLL_MS;
  }

  protected path(): string {
    return this.symbolPath("program-trades");
  }

  protected receive(timeline: ProgramTradeTimeline): void {
    if (timeline.date != null) return;
    const day = this.dayStart();
    const { rows, mark } = programRowsAfter(timeline.points, this.mark?.day === day ? this.mark : null, day);
    this.mark = mark;
    for (const row of rows) this.deliver({ type: "feed_program", sub: this.sub, row });
  }
}

class BrokersPoll extends FeedPoll<BrokerDay> {
  private lastT: number | null = null;

  protected intervalMs(): number {
    return PUBLIC_BROKERS_POLL_MS;
  }

  protected path(): string {
    return this.symbolPath(`brokers?date=${kstIsoDate(this.nowSeconds()).replaceAll("-", "")}`);
  }

  protected receive(day: BrokerDay): void {
    const latest = brokersAfter(day.snapshots, this.lastT);
    if (latest === null) return;
    this.lastT = latest.t;
    this.deliver({ type: "feed_brokers", sub: this.sub, brokers: latest });
  }
}

function feedPoll(sub: string, request: FeedRequest, deliver: (event: FeedEvent) => void, deps: PollDeps): RestPoll<unknown> | null {
  switch (request.kind) {
    case "trades":
      return new TradesPoll(sub, request, deliver, deps) as RestPoll<unknown>;
    case "book":
      return new BookPoll(sub, request, deliver, deps) as RestPoll<unknown>;
    case "program":
      return new ProgramPoll(sub, request, deliver, deps) as RestPoll<unknown>;
    case "brokers":
      return new BrokersPoll(sub, request, deliver, deps) as RestPoll<unknown>;
    case "micro":
      return null;
  }
}

export function restFeedRoute(deps: PollDeps = browserPollDeps): FeedRoute {
  return {
    handles: () => true,
    subscribe: (request, sub, handler) => {
      let open = true;
      const deliver = (event: FeedEvent) => {
        if (open) handler(event);
      };
      const poll = feedPoll(sub, request, deliver, deps);
      queueMicrotask(() => {
        if (!open) return;
        deliver({ type: "feed_subscribed", sub, kind: request.kind });
        poll?.start();
      });
      return () => {
        open = false;
        poll?.close();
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
