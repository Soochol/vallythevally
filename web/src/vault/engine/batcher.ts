import type { EngineMarketData } from "./types";

export const MARKET_BATCH_MS = 16;

export interface BatcherDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export class MarketBatcher {
  private pending: (EngineMarketData | null)[] = [];
  private bookSlot = new Map<string, number>();
  private timer: unknown = null;

  constructor(
    private readonly deps: BatcherDeps,
    private readonly flush: (data: readonly EngineMarketData[]) => void,
  ) {}

  push(data: readonly EngineMarketData[]): void {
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
      this.timer = this.deps.setTimer(() => this.drain(), MARKET_BATCH_MS);
    }
  }

  clear(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    this.pending = [];
    this.bookSlot.clear();
  }

  private drain(): void {
    this.timer = null;
    const ready = this.pending.filter((item): item is EngineMarketData => item !== null);
    this.pending = [];
    this.bookSlot.clear();
    if (ready.length > 0) this.flush(ready);
  }
}
