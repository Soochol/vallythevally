import type { BrokerDaySource } from "../../api/generated/BrokerDaySource";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstYyyymmdd } from "../../api/microEvents";
import type { FeedEvent, FeedRequest } from "../../api/socket";
import type { ShownVenue } from "../../lib/venue";
import { FRESH_WALL_MAX_CACHED_DATES, FreshWallBook } from "./freshWalls";

export type FreshWallFeedState = "loading" | "ready" | "empty" | "failed";

export interface FreshWallFeedDeps {
  fetch(symbol: SymbolCode, date: string, windowMin: number, signal: AbortSignal): Promise<FreshWallsPage>;
  subscribe(request: FeedRequest, handler: (m: FeedEvent) => void): () => void;
  now(): UnixSeconds;
  changed(): void;
  maxCachedDates?: number;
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
  readonly book: FreshWallBook;
  private readonly maxCachedDates: number;
  private readonly fetched = new Map<string, BrokerDaySource>();
  private readonly windowMsByDate = new Map<string, number>();
  private readonly inFlight = new Map<string, AbortController>();
  private readonly failedDates = new Set<string>();
  private currentDates: string[] = [];
  private currentDatesSet = new Set<string>();
  private liveStop: (() => void) | null = null;
  private active = true;
  private liveEnabled = true;
  private disposed = false;

  constructor(
    readonly symbol: SymbolCode,
    readonly venue: ShownVenue | null,
    readonly windowMin: number,
    private readonly deps: FreshWallFeedDeps,
  ) {
    this.maxCachedDates = Math.max(1, deps.maxCachedDates ?? FRESH_WALL_MAX_CACHED_DATES);
    this.book = new FreshWallBook(this.maxCachedDates);
  }

  get state(): FreshWallFeedState {
    if (this.currentDates.length === 0) return "loading";
    let hasLoading = false;
    let hasFailed = false;
    for (const date of this.currentDates) {
      if (this.inFlight.has(date)) {
        hasLoading = true;
        continue;
      }
      const source = this.fetched.get(date);
      if (source !== undefined) {
        if (source !== "none") return "ready";
        continue;
      }
      if (this.failedDates.has(date)) {
        hasFailed = true;
        continue;
      }
      hasLoading = true;
    }
    if (hasLoading) return "loading";
    if (hasFailed) return "failed";
    return "empty";
  }

  stateForDate(date: string): FreshWallFeedState {
    if (this.inFlight.has(date)) return "loading";
    const source = this.fetched.get(date);
    if (source !== undefined) return source === "none" ? "empty" : "ready";
    if (this.failedDates.has(date)) return "failed";
    return "loading";
  }

  windowMsOn(date: string): number | null {
    return this.windowMsByDate.get(date) ?? null;
  }

  cover(bars: readonly { t: UnixSeconds }[]): void {
    if (this.disposed) return;
    const dates = barDates(bars);
    this.currentDates = dates;
    this.currentDatesSet = new Set(dates);
    this.touchCached(dates);
    for (const date of dates) {
      if (!this.fetched.has(date) && !this.inFlight.has(date) && !this.failedDates.has(date)) {
        this.fetchDate(date);
      }
    }
    this.syncLive();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.stopLive();
  }

  setLiveEnabled(enabled: boolean): void {
    if (this.liveEnabled === enabled) return;
    this.liveEnabled = enabled;
    this.syncLive();
  }

  dispose(): void {
    this.disposed = true;
    this.stopLive();
    for (const abort of this.inFlight.values()) abort.abort();
    this.inFlight.clear();
    this.fetched.clear();
    this.windowMsByDate.clear();
    this.failedDates.clear();
    this.currentDates = [];
    this.currentDatesSet.clear();
    this.book.clear();
  }

  private syncLive(): void {
    const today = kstYyyymmdd(this.deps.now() * 1000);
    if (this.active && this.liveEnabled && this.currentDatesSet.has(today)) this.startLive();
    else this.stopLive();
  }

  private startLive(): void {
    if (this.liveStop !== null) return;
    this.liveStop = this.deps.subscribe({ symbol: this.symbol, kind: "micro", venue: "combined" }, (message) => {
      if (this.disposed) return;
      if (message.type === "feed_fresh_wall") {
        this.book.applyChange(message.change, this.currentDatesSet);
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
    this.failedDates.delete(date);
    this.fetchDate(date);
  }

  private touchCached(dates: readonly string[]): void {
    for (const date of dates) {
      const source = this.fetched.get(date);
      if (source !== undefined) {
        this.fetched.delete(date);
        this.fetched.set(date, source);
      }
    }
    this.book.touchDates(dates);
  }

  private pruneCache(): void {
    if (this.fetched.size <= this.maxCachedDates) return;
    for (const date of this.fetched.keys()) {
      if (this.fetched.size <= this.maxCachedDates) break;
      if (this.currentDatesSet.has(date) || this.inFlight.has(date)) continue;
      this.fetched.delete(date);
      this.windowMsByDate.delete(date);
      this.failedDates.delete(date);
      this.book.deleteDay(date);
    }
  }

  private fetchDate(date: string): void {
    const abort = new AbortController();
    this.inFlight.set(date, abort);
    this.deps.fetch(this.symbol, date, this.windowMin, abort.signal).then(
      (page) => {
        if (this.inFlight.get(date) === abort) this.inFlight.delete(date);
        if (this.disposed || abort.signal.aborted) return;
        this.failedDates.delete(date);
        this.fetched.delete(date);
        this.fetched.set(date, page.source);
        this.windowMsByDate.set(date, page.windowMs);
        this.book.replaceDay(date, page.walls, this.currentDatesSet);
        this.pruneCache();
        this.deps.changed();
      },
      () => {
        if (this.inFlight.get(date) === abort) this.inFlight.delete(date);
        if (this.disposed || abort.signal.aborted) return;
        this.failedDates.add(date);
        this.deps.changed();
      },
    );
  }
}
