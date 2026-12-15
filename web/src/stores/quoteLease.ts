import type { SymbolCode } from "../api/generated/SymbolCode";
import type { LeaseOptions } from "./quoteBook";

export const WINDOW_LEASE_DEBOUNCE_MS = 120;

export interface QuoteLeaseTarget {
  lease(symbols: readonly SymbolCode[], options?: LeaseOptions): () => void;
}

export class DebouncedSlotLease<Slot> {
  private readonly slots = new Map<symbol, Slot>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly equals: (a: Slot, b: Slot) => boolean,
    private readonly apply: (slots: Iterable<Slot>) => void,
    private readonly debounceMs = WINDOW_LEASE_DEBOUNCE_MS,
  ) {}

  register(token: symbol, slot: Slot): void {
    const existing = this.slots.get(token);
    if (existing !== undefined && this.equals(existing, slot)) return;
    const isInitial = existing === undefined;
    this.slots.set(token, slot);
    if (isInitial) {
      this.flush();
      return;
    }
    this.scheduleFlush();
  }

  unregister(token: symbol): void {
    if (!this.slots.delete(token)) return;
    this.flush();
  }

  reset(): void {
    this.clearTimer();
    this.slots.clear();
    this.flush();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleFlush(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
  }

  private flush(): void {
    this.clearTimer();
    this.apply(this.slots.values());
  }
}

export class LeaseHandle {
  private release: (() => void) | null = null;
  private leased: readonly SymbolCode[] = [];

  constructor(
    private readonly target: QuoteLeaseTarget,
    private readonly options?: LeaseOptions,
  ) {}

  current(): readonly SymbolCode[] {
    return this.leased;
  }

  update(next: readonly SymbolCode[]): void {
    if (this.leased.length === next.length && this.leased.every((code, i) => code === next[i])) {
      return;
    }
    const nextRelease = next.length > 0 ? this.target.lease(next, this.options) : null;
    this.release?.();
    this.release = nextRelease;
    this.leased = next;
  }
}
