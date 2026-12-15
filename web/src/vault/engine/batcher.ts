import type { MarketItemRef } from "./marketWire";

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

function appendMarketItem(target: (MarketItemRef | null)[], coalesceSlots: Map<string, number>, item: MarketItemRef): boolean {
  let replaced = false;
  if (item.coalesceKey !== null) {
    const previous = coalesceSlots.get(item.coalesceKey);
    if (previous !== undefined) {
      target[previous] = null;
      replaced = true;
    }
    coalesceSlots.set(item.coalesceKey, target.length);
  }
  target.push(item);
  return replaced;
}

function collapseLatest(data: readonly MarketItemRef[]): readonly MarketItemRef[] {
  if (data.length <= 1) return data;
  const out: (MarketItemRef | null)[] = [];
  const coalesceSlots = new Map<string, number>();
  let collapsed = false;
  for (const item of data) {
    if (appendMarketItem(out, coalesceSlots, item)) collapsed = true;
  }
  return collapsed ? out.filter((item): item is MarketItemRef => item !== null) : data;
}

export class MarketBatcher {
  private pending: (MarketItemRef | null)[] = [];
  private coalesceSlots = new Map<string, number>();
  private hasCollapsed = false;
  private timer: unknown = null;
  private lastFlushMs = Number.NEGATIVE_INFINITY;
  private pendingTiming: BatcherTiming | null = null;

  constructor(
    private readonly deps: BatcherDeps,
    private readonly flush: (data: readonly MarketItemRef[], timing?: BatcherTiming) => void,
  ) {}

  push(data: readonly MarketItemRef[], timing?: BatcherTiming): void {
    if (data.length === 0) return;
    const now = this.deps.now();
    if (this.timer === null && this.pending.length === 0 && now - this.lastFlushMs >= MARKET_COALESCE_MS) {
      this.lastFlushMs = now;
      this.flush(collapseLatest(data), timing);
      return;
    }
    if (timing !== undefined) {
      this.pendingTiming = this.pendingTiming === null ? timing : { t1: Math.min(this.pendingTiming.t1, timing.t1), t2: Math.max(this.pendingTiming.t2, timing.t2) };
    }
    for (const item of data) {
      if (appendMarketItem(this.pending, this.coalesceSlots, item)) this.hasCollapsed = true;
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
    this.coalesceSlots.clear();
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
    this.coalesceSlots.clear();
    this.hasCollapsed = false;
    this.pendingTiming = null;
    const ready = collapsed ? pending.filter((item): item is MarketItemRef => item !== null) : (pending as MarketItemRef[]);
    if (ready.length > 0) this.flush(ready, timing);
  }
}
