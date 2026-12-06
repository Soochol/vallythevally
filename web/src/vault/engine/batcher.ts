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

function appendMarketItem(target: (EngineMarketData | null)[], bookSlot: Map<string, number>, item: EngineMarketData): boolean {
  let replaced = false;
  if (item.type === "book") {
    const slotKey = `${item.symbol}|${item.venue}`;
    const previous = bookSlot.get(slotKey);
    if (previous !== undefined) {
      target[previous] = null;
      replaced = true;
    }
    bookSlot.set(slotKey, target.length);
  }
  target.push(item);
  return replaced;
}

function collapseBooks(data: readonly EngineMarketData[]): readonly EngineMarketData[] {
  if (data.length <= 1) return data;
  const out: (EngineMarketData | null)[] = [];
  const bookSlot = new Map<string, number>();
  let collapsed = false;
  for (const item of data) {
    if (appendMarketItem(out, bookSlot, item)) collapsed = true;
  }
  return collapsed ? out.filter((item): item is EngineMarketData => item !== null) : data;
}

export class MarketBatcher {
  private pending: (EngineMarketData | null)[] = [];
  private bookSlot = new Map<string, number>();
  private hasCollapsed = false;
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
      if (appendMarketItem(this.pending, this.bookSlot, item)) this.hasCollapsed = true;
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
    this.hasCollapsed = false;
    this.pendingTiming = null;
    this.lastFlushMs = Number.NEGATIVE_INFINITY;
  }

  private drain(): void {
    this.timer = null;
    this.lastFlushMs = this.deps.now();
    const pending = this.pending;
    const collapsed = this.hasCollapsed;
    const timing = this.pendingTiming ?? undefined;
    this.pending = [];
    this.bookSlot.clear();
    this.hasCollapsed = false;
    this.pendingTiming = null;
    const ready = collapsed ? pending.filter((item): item is EngineMarketData => item !== null) : (pending as EngineMarketData[]);
    if (ready.length > 0) this.flush(ready, timing);
  }
}
