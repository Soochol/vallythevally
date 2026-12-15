import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { LeaseOptions } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { dedupeSymbols } from "../watch/watchColumns";
import { sameSymbols } from "../watch/watchVirtual";

export const SCREENER_LEASE_DEBOUNCE_MS = 120;

export interface ScreenerLeaseTarget {
  lease(symbols: readonly SymbolCode[], options?: LeaseOptions): () => void;
}

export interface ScreenerLeaseSnapshot {
  readonly leased: readonly SymbolCode[];
}

export class ScreenerLeaseCoordinator {
  private readonly slots = new Map<symbol, readonly SymbolCode[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private quoteRelease: (() => void) | null = null;
  private leased: readonly SymbolCode[] = [];

  constructor(
    private readonly quotes: ScreenerLeaseTarget,
    private readonly debounceMs = SCREENER_LEASE_DEBOUNCE_MS,
  ) {}

  register(token: symbol, symbols: readonly SymbolCode[]): void {
    const existing = this.slots.get(token);
    if (existing !== undefined && sameSymbols(existing, symbols)) {
      return;
    }
    const isInitial = existing === undefined;
    this.slots.set(token, symbols);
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

  snapshot(): ScreenerLeaseSnapshot {
    return { leased: this.leased };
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
    const lists: (readonly SymbolCode[])[] = [];
    for (const symbols of this.slots.values()) {
      if (symbols.length > 0) lists.push(symbols);
    }

    const next = dedupeSymbols(lists);
    if (!sameSymbols(this.leased, next)) {
      const nextRelease = next.length > 0 ? this.quotes.lease(next, { tier: "screener" }) : null;
      this.quoteRelease?.();
      this.quoteRelease = nextRelease;
      this.leased = next;
    }
  }
}

export const screenerLeaseCoordinator = new ScreenerLeaseCoordinator(quoteBook);

export function useScreenerWindowLease(active: boolean, symbols: readonly SymbolCode[]): void {
  const [token] = useState(() => Symbol("screener-lease"));

  useEffect(() => {
    if (!active) {
      screenerLeaseCoordinator.unregister(token);
      return;
    }
    screenerLeaseCoordinator.register(token, symbols);
  }, [active, token, symbols]);

  useEffect(() => () => {
    screenerLeaseCoordinator.unregister(token);
  }, [token]);
}
