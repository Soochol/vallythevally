import type { EngineMarketData } from "./types";

export const MARKET_COALESCE_MS = 4;

export interface BatcherTiming {
  readonly t1: number;
  readonly t2: number;
}

export interface BatcherDeps {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

function collapseBooks(data: readonly EngineMarketData[]): EngineMarketData[] {
  const out: (EngineMarketData | null)[] = [];
  const bookSlot = new Map<string, number>();
  for (const item of data) {
    if (item.type === "book") {
      const slotKey = `${item.symbol}|${item.venue}`;
      const previous = bookSlot.get(slotKey);
      if (previous !== undefined) out[previous] = null;
      bookSlot.set(slotKey, out.length);
    }
    out.push(item);
  }
  return out.filter((item): item is EngineMarketData => item !== null);
}

export class MarketBatcher {
  private pending: (EngineMarketData | null)[] = [];
  private bookSlot = new Map<string, number>();
  private timer: unknown = null;
  private lastFlushMs = Number.NEGATIVE_INFINITY;
  private pendingTiming: BatcherTiming | null = null;

  constructor(
    private readonly deps: BatcherDeps,
    private readonly flush: (data: readonly EngineMarketData[], timing?: BatcherTiming) => void,
  ) {}

  push(data: readonly EngineMarketData[], timing?: BatcherTiming): void {
    if (data.length === 0) return;
    const now = this.deps.now();
    if (this.timer === null && this.pending.length === 0 && now - this.lastFlushMs >= MARKET_COALESCE_MS) {
      this.lastFlushMs = now;
      this.flush(collapseBooks(data), timing);
      return;
    }
    if (timing !== undefined) {
      this.pendingTiming = this.pendingTiming === null ? timing : { t1: Math.min(this.pendingTiming.t1, timing.t1), t2: Math.max(this.pendingTiming.t2, timing.t2) };
    }
    for (const item of data) {
      if (item.type === "book") {
        const slotKey = `${item.symbol}|${item.venue}`;
        const previous = this.bookSlot.get(slotKey);
        if (previous !== undefined) this.pending[previous] = null;
        this.bookSlot.set(slotKey, this.pending.length);
      }
      this.pending.push(item);
    }
    if (this.timer === null && this.pending.length > 0) {
      const delay = Math.max(0, MARKET_COALESCE_MS - (now - this.lastFlushMs));
      this.timer = this.deps.setTimer(() => this.drain(), delay);
    }
  }

  clear(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    this.pending = [];
    this.bookSlot.clear();
    this.pendingTiming = null;
    this.lastFlushMs = Number.NEGATIVE_INFINITY;
  }

  private drain(): void {
    this.timer = null;
    this.lastFlushMs = this.deps.now();
    const ready = this.pending.filter((item): item is EngineMarketData => item !== null);
    const timing = this.pendingTiming ?? undefined;
    this.pending = [];
    this.bookSlot.clear();
    this.pendingTiming = null;
    if (ready.length > 0) this.flush(ready, timing);
  }
}
