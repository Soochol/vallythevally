import type { BrokerDaySource } from "../../api/generated/BrokerDaySource";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstYyyymmdd } from "../../api/microEvents";
import type { FeedEvent, FeedRequest } from "../../api/socket";
import type { ShownVenue } from "../../lib/venue";
import { FreshWallBook } from "./freshWalls";

export type FreshWallFeedState = "loading" | "ready" | "empty" | "failed";

export interface FreshWallFeedDeps {
  fetch(symbol: SymbolCode, date: string, windowMin: number, signal: AbortSignal): Promise<FreshWallsPage>;
  subscribe(request: FeedRequest, handler: (m: FeedEvent) => void): () => void;
  now(): UnixSeconds;
  changed(): void;
}

const KST_OFFSET_SEC = 9 * 3_600;
const DAY_SECONDS = 86_400;

export function barDates(bars: readonly { t: UnixSeconds }[]): string[] {
  const dates: string[] = [];
  let lastDayIndex = -1;
  for (const bar of bars) {
    const dayIndex = Math.floor((bar.t + KST_OFFSET_SEC) / DAY_SECONDS);
    if (dayIndex === lastDayIndex) continue;
    lastDayIndex = dayIndex;
    const date = kstYyyymmdd(bar.t * 1000);
    if (!dates.includes(date)) dates.push(date);
  }
  return dates;
}

export class FreshWallFeed {
  readonly book = new FreshWallBook();
  private readonly fetched = new Map<string, BrokerDaySource>();
  private readonly windowMsByDate = new Map<string, number>();
  private readonly inFlight = new Map<string, AbortController>();
  private failures = 0;
  private liveStop: (() => void) | null = null;
  private active = true;
  private disposed = false;

  constructor(
    readonly symbol: SymbolCode,
    readonly venue: ShownVenue | null,
    readonly windowMin: number,
    private readonly deps: FreshWallFeedDeps,
  ) {}

  get state(): FreshWallFeedState {
    if (this.fetched.size === 0) return this.failures > 0 && this.inFlight.size === 0 ? "failed" : "loading";
    for (const source of this.fetched.values()) if (source !== "none") return "ready";
    return this.inFlight.size > 0 ? "loading" : "empty";
  }

  windowMsOn(date: string): number | null {
    return this.windowMsByDate.get(date) ?? null;
  }

  cover(bars: readonly { t: UnixSeconds }[]): void {
    if (this.disposed) return;
    const dates = barDates(bars);
    for (const date of dates) {
      if (!this.fetched.has(date) && !this.inFlight.has(date)) this.fetchDate(date);
    }
    const today = kstYyyymmdd(this.deps.now() * 1000);
    if (this.active && dates.includes(today)) this.startLive();
    else this.stopLive();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.stopLive();
  }

  dispose(): void {
    this.disposed = true;
    this.stopLive();
    for (const abort of this.inFlight.values()) abort.abort();
    this.inFlight.clear();
    this.book.clear();
  }

  private startLive(): void {
    if (this.liveStop !== null) return;
    this.liveStop = this.deps.subscribe({ symbol: this.symbol, kind: "micro", venue: this.venue ?? undefined }, (message) => {
      if (this.disposed) return;
      if (message.type === "feed_fresh_wall") {
        this.book.applyChange(message.change);
        this.deps.changed();
      } else if (message.type === "resync") {
        this.refetch(kstYyyymmdd(this.deps.now() * 1000));
      }
    });
  }

  private stopLive(): void {
    this.liveStop?.();
    this.liveStop = null;
  }

  private refetch(date: string): void {
    this.inFlight.get(date)?.abort();
    this.inFlight.delete(date);
    this.fetched.delete(date);
    this.fetchDate(date);
  }

  private fetchDate(date: string): void {
    const abort = new AbortController();
    this.inFlight.set(date, abort);
    this.deps.fetch(this.symbol, date, this.windowMin, abort.signal).then(
      (page) => {
        if (this.inFlight.get(date) === abort) this.inFlight.delete(date);
        if (this.disposed || abort.signal.aborted) return;
        this.fetched.set(date, page.source);
        this.windowMsByDate.set(date, page.windowMs);
        this.book.replaceDay(date, page.walls);
        this.deps.changed();
      },
      () => {
        if (this.inFlight.get(date) === abort) this.inFlight.delete(date);
        if (this.disposed || abort.signal.aborted) return;
        this.failures += 1;
        this.deps.changed();
      },
    );
  }
}
