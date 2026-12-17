import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DebouncedSlotLease, LeaseHandle, type QuoteLeaseTarget } from "../../stores/quoteLease";
import { quoteBook } from "../../stores/realtime";
import { watchMicroBook } from "../../stores/watchMicro";
import { sameSymbols } from "./watchVirtual";

export type WatchLeaseTarget = QuoteLeaseTarget;

export const WATCH_LEASE_DEBOUNCE_MS = 120;

export function dedupeSymbols(lists: readonly (readonly SymbolCode[])[]): SymbolCode[] {
  return [...new Set(lists.flat())];
}

export function capWatchLeases(lists: readonly (readonly SymbolCode[])[], cap = Number.POSITIVE_INFINITY): Pick<WatchLeaseSnapshot, "leased" | "overflow"> {
  const unique = dedupeSymbols(lists);
  const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : unique.length;
  return { leased: unique.slice(0, limit), overflow: unique.slice(limit) };
}

interface WatchLeaseSlot {
  readonly symbols: readonly SymbolCode[];
  readonly needsMicro: boolean;
}

export interface WatchLeaseSnapshot {
  readonly leased: readonly SymbolCode[];
  readonly overflow: readonly SymbolCode[];
  readonly microLeased: readonly SymbolCode[];
}

export class WatchLeaseCoordinator {
  private readonly quotesHandle: LeaseHandle;
  private readonly microHandle: LeaseHandle;
  private readonly slots: DebouncedSlotLease<WatchLeaseSlot>;
  private overflow: readonly SymbolCode[] = [];

  constructor(
    quotes: WatchLeaseTarget,
    micro: WatchLeaseTarget,
    private readonly cap = Number.POSITIVE_INFINITY,
    debounceMs = WATCH_LEASE_DEBOUNCE_MS,
  ) {
    this.quotesHandle = new LeaseHandle(quotes, { tier: "watch" });
    this.microHandle = new LeaseHandle(micro);
    this.slots = new DebouncedSlotLease(
      (a, b) => a.needsMicro === b.needsMicro && sameSymbols(a.symbols, b.symbols),
      (entries) => this.flush(entries),
      debounceMs,
    );
  }

  register(token: symbol, symbols: readonly SymbolCode[], needsMicro: boolean): void {
    this.slots.register(token, { symbols, needsMicro });
  }

  unregister(token: symbol): void {
    this.slots.unregister(token);
  }

  snapshot(): WatchLeaseSnapshot {
    return {
      leased: this.quotesHandle.current(),
      overflow: this.overflow,
      microLeased: this.microHandle.current(),
    };
  }

  reset(): void {
    this.slots.reset();
  }

  private flush(entries: Iterable<WatchLeaseSlot>): void {
    const allLists: (readonly SymbolCode[])[] = [];
    const microWanted: (readonly SymbolCode[])[] = [];
    for (const slot of entries) {
      if (slot.symbols.length === 0) continue;
      allLists.push(slot.symbols);
      if (slot.needsMicro) microWanted.push(slot.symbols);
    }

    const { leased, overflow } = capWatchLeases(allLists, this.cap);
    const leasedSet = new Set(leased);
    const nextMicro = microWanted.length === 0
      ? []
      : dedupeSymbols(microWanted).filter((code) => leasedSet.has(code));

    this.quotesHandle.update(leased);
    this.microHandle.update(nextMicro);

    this.overflow = overflow;
  }
}

export const watchLeaseCoordinator = new WatchLeaseCoordinator(quoteBook, watchMicroBook);

export function useWatchWindowLease(active: boolean, symbols: readonly SymbolCode[], needsMicro: boolean): void {
  const [token] = useState(() => Symbol("watch-lease"));

  useEffect(() => {
    if (!active) {
      watchLeaseCoordinator.unregister(token);
      return;
    }
    watchLeaseCoordinator.register(token, symbols, needsMicro);
  }, [active, token, symbols, needsMicro]);

  useEffect(() => () => {
    watchLeaseCoordinator.unregister(token);
  }, [token]);
}
