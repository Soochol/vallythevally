import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import {
  DebouncedSlotLease,
  LeaseHandle,
  type QuoteLeaseTarget,
  WINDOW_LEASE_DEBOUNCE_MS,
} from "../../stores/quoteLease";
import { quoteBook } from "../../stores/realtime";
import { dedupeSymbols } from "../watch/watchColumns";
import { sameSymbols } from "../watch/watchVirtual";

export const SCREENER_LEASE_DEBOUNCE_MS = WINDOW_LEASE_DEBOUNCE_MS;

export type ScreenerLeaseTarget = QuoteLeaseTarget;

export interface ScreenerLeaseSnapshot {
  readonly leased: readonly SymbolCode[];
}

export class ScreenerLeaseCoordinator {
  private readonly handle: LeaseHandle;
  private readonly slots: DebouncedSlotLease<readonly SymbolCode[]>;

  constructor(quotes: ScreenerLeaseTarget, debounceMs = SCREENER_LEASE_DEBOUNCE_MS) {
    this.handle = new LeaseHandle(quotes, { tier: "screener" });
    this.slots = new DebouncedSlotLease(sameSymbols, (entries) => this.flush(entries), debounceMs);
  }

  register(token: symbol, symbols: readonly SymbolCode[]): void {
    this.slots.register(token, symbols);
  }

  unregister(token: symbol): void {
    this.slots.unregister(token);
  }

  snapshot(): ScreenerLeaseSnapshot {
    return { leased: this.handle.current() };
  }

  reset(): void {
    this.slots.reset();
  }

  private flush(entries: Iterable<readonly SymbolCode[]>): void {
    const lists: (readonly SymbolCode[])[] = [];
    for (const symbols of entries) {
      if (symbols.length > 0) lists.push(symbols);
    }
    this.handle.update(dedupeSymbols(lists));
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
