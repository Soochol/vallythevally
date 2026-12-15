import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { LeaseOptions } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { watchMicroBook } from "../../stores/watchMicro";
import { capWatchLeases, dedupeSymbols, WATCH_LEASE_DEBOUNCE_MS } from "./watchColumns";
import { sameSymbols } from "./watchVirtual";

export interface WatchLeaseTarget {
  lease(symbols: readonly SymbolCode[], options?: LeaseOptions): () => void;
}

interface WatchLeaseSlot {
  symbols: readonly SymbolCode[];
  needsMicro: boolean;
}

export interface WatchLeaseSnapshot {
  readonly leased: readonly SymbolCode[];
  readonly overflow: readonly SymbolCode[];
  readonly microLeased: readonly SymbolCode[];
}

export class WatchLeaseCoordinator {
  private readonly slots = new Map<symbol, WatchLeaseSlot>();
  private readonly listeners = new Map<SymbolCode, Set<() => void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private quoteRelease: (() => void) | null = null;
  private microRelease: (() => void) | null = null;
  private leased: readonly SymbolCode[] = [];
  private overflow: readonly SymbolCode[] = [];
  private microLeased: readonly SymbolCode[] = [];
  private overflowSet = new Set<SymbolCode>();

  constructor(
    private readonly quotes: WatchLeaseTarget,
    private readonly micro: WatchLeaseTarget,
    private readonly cap = Number.POSITIVE_INFINITY,
    private readonly debounceMs = WATCH_LEASE_DEBOUNCE_MS,
  ) {}

  register(token: symbol, symbols: readonly SymbolCode[], needsMicro: boolean): void {
    const existing = this.slots.get(token);
    if (existing !== undefined && existing.needsMicro === needsMicro && sameSymbols(existing.symbols, symbols)) {
      return;
    }
    const isInitial = existing === undefined;
    this.slots.set(token, { symbols, needsMicro });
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

  isOverflow(code: SymbolCode): boolean {
    return this.overflowSet.has(code);
  }

  subscribeOverflow(code: SymbolCode, listener: () => void): () => void {
    let bucket = this.listeners.get(code);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(code, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0 && this.listeners.get(code) === bucket) {
        this.listeners.delete(code);
      }
    };
  }

  snapshot(): WatchLeaseSnapshot {
    return { leased: this.leased, overflow: this.overflow, microLeased: this.microLeased };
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
    const allLists: (readonly SymbolCode[])[] = [];
    const microWanted: (readonly SymbolCode[])[] = [];
    for (const slot of this.slots.values()) {
      if (slot.symbols.length === 0) continue;
      allLists.push(slot.symbols);
      if (slot.needsMicro) microWanted.push(slot.symbols);
    }

    const { leased, overflow } = capWatchLeases(allLists, this.cap);
    const leasedSet = new Set(leased);
    const nextMicro = microWanted.length === 0
      ? []
      : dedupeSymbols(microWanted).filter((code) => leasedSet.has(code));

    if (!sameSymbols(this.leased, leased)) {
      const nextRelease = leased.length > 0 ? this.quotes.lease(leased, { tier: "watch" }) : null;
      this.quoteRelease?.();
      this.quoteRelease = nextRelease;
      this.leased = leased;
    }

    if (!sameSymbols(this.microLeased, nextMicro)) {
      const nextRelease = nextMicro.length > 0 ? this.micro.lease(nextMicro) : null;
      this.microRelease?.();
      this.microRelease = nextRelease;
      this.microLeased = nextMicro;
    }

    const nextOverflowSet = new Set(overflow);
    const changed = new Set<SymbolCode>();
    for (const code of this.overflowSet) if (!nextOverflowSet.has(code)) changed.add(code);
    for (const code of nextOverflowSet) if (!this.overflowSet.has(code)) changed.add(code);
    this.overflow = overflow;
    this.overflowSet = nextOverflowSet;
    for (const code of changed) {
      const bucket = this.listeners.get(code);
      if (bucket) for (const listener of bucket) listener();
    }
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

export function useWatchLeaseLimited(code: SymbolCode): boolean {
  const subscribe = useCallback(
    (listener: () => void) => watchLeaseCoordinator.subscribeOverflow(code, listener),
    [code],
  );
  return useSyncExternalStore(
    subscribe,
    () => watchLeaseCoordinator.isOverflow(code),
    () => watchLeaseCoordinator.isOverflow(code),
  );
}
