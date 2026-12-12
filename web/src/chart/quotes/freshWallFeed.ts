import { ApiRequestError } from "../../api/http";
import type { BrokerDaySource } from "../../api/generated/BrokerDaySource";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstYyyymmdd } from "../../api/microEvents";
import type { FeedRequest } from "../../feed/marketSocket";
import type { ScreenFeedEvent } from "../../feed/lossGate";
import type { ShownVenue } from "../../lib/venue";
import { FRESH_WALL_MAX_CACHED_DATES, FreshWallBook } from "./freshWalls";

export type FreshWallFeedState = "loading" | "ready" | "empty" | "failed";

export interface FreshWallFeedDeps {
  fetch(symbol: SymbolCode, date: string, windowMin: number, signal: AbortSignal): Promise<FreshWallsPage>;
  subscribe(request: FeedRequest, handler: (m: ScreenFeedEvent) => void): () => void;
  now(): UnixSeconds;
  changed(): void;
  maxCachedDates?: number;
}

const KST_OFFSET_SEC = 9 * 3_600;
const DAY_SECONDS = 86_400;
const DEFAULT_TRANSIENT_RETRY_SEC = 5;

function transientRetryAt(error: unknown, now: UnixSeconds): UnixSeconds | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.manualActionRequired) return null;
  if (error.retryAt !== null) return error.retryAt;
  if (
    error.code === "network"
    || error.code === "kiwoom_unavailable"
    || error.code === "collector_unavailable"
    || error.reason === "rate_limited"
  ) {
    return now + DEFAULT_TRANSIENT_RETRY_SEC;
  }
  return null;
}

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

type DateState =
  | { kind: "loading"; abort: AbortController }
  | { kind: "loaded"; source: BrokerDaySource; windowMs: number }
  | { kind: "retry"; retryAt: UnixSeconds }
  | { kind: "failed" };

export class FreshWallFeed {
  readonly book: FreshWallBook;
  private readonly maxCachedDates: number;
  private readonly dates = new Map<string, DateState>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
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
      const entry = this.dates.get(date);
      if (entry === undefined || entry.kind === "loading") {
        hasLoading = true;
        continue;
      }
      if (entry.kind === "loaded") {
        if (entry.source !== "none") return "ready";
        continue;
      }
      hasFailed = true;
    }
    if (hasLoading) return "loading";
    if (hasFailed) return "failed";
    return "empty";
  }

  stateForDate(date: string): FreshWallFeedState {
    const entry = this.dates.get(date);
    if (entry === undefined || entry.kind === "loading") return "loading";
    if (entry.kind === "loaded") return entry.source === "none" ? "empty" : "ready";
    return "failed";
  }

  windowMsOn(date: string): number | null {
    const entry = this.dates.get(date);
    return entry?.kind === "loaded" ? entry.windowMs : null;
  }

  cover(bars: readonly { t: UnixSeconds }[]): void {
    if (this.disposed) return;
    const dates = barDates(bars);
    this.currentDates = dates;
    this.currentDatesSet = new Set(dates);
    this.touchCached(dates);
    const now = this.deps.now();
    for (const date of dates) {
      const entry = this.dates.get(date);
      if (entry !== undefined && (entry.kind !== "retry" || now < entry.retryAt)) continue;
      this.fetchDate(date);
    }
    this.scheduleRetry();
    this.syncLive();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.stopLive();
      this.stopRetryTimer();
      return;
    }
    this.syncLive();
    this.retryDueDates();
    this.scheduleRetry();
  }

  setLiveEnabled(enabled: boolean): void {
    if (this.liveEnabled === enabled) return;
    this.liveEnabled = enabled;
    this.syncLive();
  }

  dispose(): void {
    this.disposed = true;
    this.stopLive();
    this.stopRetryTimer();
    for (const entry of this.dates.values()) {
      if (entry.kind === "loading") entry.abort.abort();
    }
    this.dates.clear();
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
        const evicted = this.book.applyChange(message.change, this.keepDates());
        this.dropEvicted(evicted);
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

  private stopRetryTimer(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private retryDueDates(): void {
    if (this.disposed || !this.active) return;
    const now = this.deps.now();
    for (const date of this.currentDates) {
      const entry = this.dates.get(date);
      if (entry?.kind !== "retry" || now < entry.retryAt) continue;
      this.fetchDate(date);
    }
  }

  private scheduleRetry(): void {
    this.stopRetryTimer();
    if (this.disposed || !this.active) return;
    let earliest: UnixSeconds | null = null;
    for (const date of this.currentDates) {
      const entry = this.dates.get(date);
      if (entry?.kind !== "retry") continue;
      if (earliest === null || entry.retryAt < earliest) earliest = entry.retryAt;
    }
    if (earliest === null) return;
    const delayMs = Math.max(0, (earliest - this.deps.now()) * 1000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryDueDates();
      this.scheduleRetry();
    }, delayMs);
  }

  private keepDates(): Set<string> {
    const keep = new Set(this.currentDatesSet);
    for (const [date, entry] of this.dates) {
      if (entry.kind === "loading") keep.add(date);
    }
    return keep;
  }

  private dropEvicted(dates: readonly string[]): void {
    for (const date of dates) {
      const entry = this.dates.get(date);
      if (entry !== undefined && entry.kind !== "loading") {
        this.dates.delete(date);
      }
    }
  }

  private refetch(date: string): void {
    const entry = this.dates.get(date);
    if (entry?.kind === "loading") entry.abort.abort();
    this.dates.delete(date);
    this.fetchDate(date);
  }

  private touchCached(dates: readonly string[]): void {
    for (const date of dates) {
      const entry = this.dates.get(date);
      if (entry?.kind === "loaded") {
        this.dates.delete(date);
        this.dates.set(date, entry);
      }
    }
    this.book.touchDates(dates);
  }

  private pruneCache(): void {
    let loadedCount = 0;
    for (const entry of this.dates.values()) {
      if (entry.kind === "loaded") loadedCount++;
    }
    if (loadedCount <= this.maxCachedDates) return;
    for (const [date, entry] of this.dates) {
      if (loadedCount <= this.maxCachedDates) break;
      if (entry.kind !== "loaded" || this.currentDatesSet.has(date)) continue;
      this.dates.delete(date);
      this.book.deleteDay(date);
      loadedCount--;
    }
  }

  private fetchDate(date: string): void {
    const abort = new AbortController();
    this.dates.set(date, { kind: "loading", abort });
    this.deps.fetch(this.symbol, date, this.windowMin, abort.signal).then(
      (page) => {
        const current = this.dates.get(date);
        const stillSame = current?.kind === "loading" && current.abort === abort;
        if (this.disposed || abort.signal.aborted) {
          if (stillSame) this.dates.delete(date);
          return;
        }
        if (!stillSame) return;
        this.dates.delete(date);
        this.dates.set(date, { kind: "loaded", source: page.source, windowMs: page.windowMs });
        const evicted = this.book.replaceDay(date, page.walls, this.keepDates());
        this.dropEvicted(evicted);
        this.pruneCache();
        this.scheduleRetry();
        this.deps.changed();
      },
      (error: unknown) => {
        const current = this.dates.get(date);
        const stillSame = current?.kind === "loading" && current.abort === abort;
        if (this.disposed || abort.signal.aborted) {
          if (stillSame) this.dates.delete(date);
          return;
        }
        if (!stillSame) return;
        const retryAt = transientRetryAt(error, this.deps.now());
        if (retryAt !== null) {
          this.dates.set(date, { kind: "retry", retryAt });
          this.scheduleRetry();
        } else {
          this.dates.set(date, { kind: "failed" });
        }
        this.deps.changed();
      },
    );
  }
}
