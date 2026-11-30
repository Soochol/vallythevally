import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WhaleEvent } from "../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../api/generated/WhaleStockSummary";
import type { MarketSocket, WhaleSocketEvent } from "../api/socket";

const MAX_EVENTS = 2_000;

export interface WhaleBookSnapshot {
  readonly events: readonly WhaleEvent[];
  readonly summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>;
  readonly watchedCount: number;
  readonly initialized: boolean;
}

export class WhaleBook {
  private events: WhaleEvent[] = [];
  private summaries = new Map<SymbolCode, WhaleStockSummary>();
  private watchedCount = 0;
  private initialized = false;
  private pendingEvents: WhaleEvent[] = [];
  private pendingSummaries = new Map<SymbolCode, WhaleStockSummary>();
  private pendingWatchedCount: number | null = null;
  private rafId: number | null = null;
  private snapshot: WhaleBookSnapshot = { events: this.events, summaries: this.summaries, watchedCount: 0, initialized: false };
  private readonly listeners = new Set<() => void>();
  private unsubSocket: (() => void) | null = null;

  constructor(private readonly socket: Pick<MarketSocket, "subscribeWhales">) {}

  getSnapshot(): WhaleBookSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.unsubSocket === null) {
      this.unsubSocket = this.socket.subscribeWhales((event) => this.onEvent(event));
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        this.pendingEvents = [];
        this.pendingSummaries.clear();
        this.pendingWatchedCount = null;
        if (this.unsubSocket !== null) {
          this.unsubSocket();
          this.unsubSocket = null;
        }
      }
    };
  }

  clear(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingEvents = [];
    this.pendingSummaries.clear();
    this.pendingWatchedCount = null;
    this.events = [];
    this.summaries = new Map();
    this.watchedCount = 0;
    this.initialized = false;
    this.publish();
  }

  private onEvent(event: WhaleSocketEvent): void {
    if (event.type === "whale_snapshot") {
      if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.pendingEvents = [];
      this.pendingSummaries.clear();
      this.pendingWatchedCount = null;
      this.events = event.events.slice(0, MAX_EVENTS);
      const nextSummaries = new Map<SymbolCode, WhaleStockSummary>();
      for (const s of event.summaries) nextSummaries.set(s.symbol, s);
      this.summaries = nextSummaries;
      this.watchedCount = event.watchedCount;
      this.initialized = true;
      this.publish();
      return;
    }
    this.pendingEvents.push(event.event);
    this.pendingSummaries.set(event.summary.symbol, event.summary);
    this.pendingWatchedCount = event.watchedCount;
    if (typeof requestAnimationFrame !== "function") {
      this.flushPending();
      return;
    }
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        this.flushPending();
      });
    }
  }

  private flushPending(): void {
    if (this.pendingEvents.length === 0 && this.pendingSummaries.size === 0) return;
    const incoming = this.pendingEvents.reverse();
    this.pendingEvents = [];
    this.events = [...incoming, ...this.events].slice(0, MAX_EVENTS);
    const nextSummaries = new Map(this.summaries);
    for (const [symbol, summary] of this.pendingSummaries) nextSummaries.set(symbol, summary);
    this.pendingSummaries.clear();
    this.summaries = nextSummaries;
    if (this.pendingWatchedCount !== null) {
      this.watchedCount = this.pendingWatchedCount;
      this.pendingWatchedCount = null;
    }
    this.initialized = true;
    this.publish();
  }

  private publish(): void {
    this.snapshot = {
      events: this.events,
      summaries: this.summaries,
      watchedCount: this.watchedCount,
      initialized: this.initialized,
    };
    for (const listener of this.listeners) listener();
  }
}
