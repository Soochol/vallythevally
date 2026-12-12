import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WhaleEvent } from "../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../api/generated/WhaleStockSummary";
import type { MarketSocket, WhaleAvailability, WhaleSocketEvent } from "../feed/marketSocket";

const MAX_EVENTS = 2_000;
const RECENT_CAP = 1_000;
const LARGE_MIN_WON = 100_000_000;
const LARGE_CAP = 1_000;

function sameWhaleEvent(a: WhaleEvent, b: WhaleEvent): boolean {
  return (
    a.at === b.at
    && a.symbol === b.symbol
    && a.side === b.side
    && a.price === b.price
    && a.quantity === b.quantity
    && a.amountWon === b.amountWon
  );
}

function hasSnapshotIdDiscontinuity(
  prevEvents: readonly WhaleEvent[],
  nextEvents: readonly WhaleEvent[],
  prevMaxId: number,
  snapMaxId: number,
): boolean {
  if (snapMaxId > 0 && snapMaxId < prevMaxId) return true;
  if (prevEvents.length === 0 || nextEvents.length === 0) return false;
  const nextById = new Map<number, WhaleEvent>();
  let snapMinId = Number.POSITIVE_INFINITY;
  for (const ev of nextEvents) {
    nextById.set(ev.id, ev);
    if (ev.id < snapMinId) snapMinId = ev.id;
  }
  let sharedCount = 0;
  for (const prev of prevEvents) {
    const next = nextById.get(prev.id);
    if (next !== undefined) {
      if (!sameWhaleEvent(prev, next)) return true;
      sharedCount += 1;
    }
  }
  if (nextEvents.length < MAX_EVENTS && sharedCount < prevEvents.length) {
    return true;
  }
  const recentTail = nextEvents[Math.min(RECENT_CAP, nextEvents.length) - 1]!;
  for (const prev of prevEvents) {
    if (prev.at > recentTail.at && !nextById.has(prev.id)) {
      return true;
    }
  }
  if (sharedCount === 0 && snapMinId > prevMaxId && recentTail.at <= prevEvents[0]!.at) {
    return true;
  }
  return false;
}

export function capTieredWhaleEvents(events: readonly WhaleEvent[]): WhaleEvent[] {
  if (events.length <= MAX_EVENTS) return Array.from(events);
  const recentEnd = Math.min(RECENT_CAP, events.length);
  const olderLarge: number[] = [];
  for (let i = recentEnd; i < events.length; i++) {
    if (events[i]!.amountWon >= LARGE_MIN_WON) {
      olderLarge.push(i);
      if (olderLarge.length === LARGE_CAP) break;
    }
  }
  const fillNeeded = Math.max(0, MAX_EVENTS - recentEnd - olderLarge.length);
  const filler: number[] = [];
  if (fillNeeded > 0) {
    for (let i = recentEnd; i < events.length; i++) {
      if (events[i]!.amountWon < LARGE_MIN_WON) {
        filler.push(i);
        if (filler.length === fillNeeded) break;
      }
    }
  }
  const out: WhaleEvent[] = events.slice(0, recentEnd);
  let largePos = 0;
  let fillPos = 0;
  while (largePos < olderLarge.length && fillPos < filler.length) {
    if (olderLarge[largePos]! < filler[fillPos]!) {
      out.push(events[olderLarge[largePos]!]!);
      largePos += 1;
    } else {
      out.push(events[filler[fillPos]!]!);
      fillPos += 1;
    }
  }
  while (largePos < olderLarge.length) {
    out.push(events[olderLarge[largePos]!]!);
    largePos += 1;
  }
  while (fillPos < filler.length) {
    out.push(events[filler[fillPos]!]!);
    fillPos += 1;
  }
  return out;
}

function compareWhaleEventsDesc(a: WhaleEvent, b: WhaleEvent): number {
  return b.at - a.at || b.id - a.id;
}

function normalizeWhaleEvents(events: readonly WhaleEvent[]): WhaleEvent[] {
  const seen = new Set<number>();
  const unique: WhaleEvent[] = [];
  for (const ev of events) {
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    unique.push(ev);
  }
  unique.sort(compareWhaleEventsDesc);
  return unique;
}

function mergeWhaleEvents(existing: WhaleEvent[], incoming: readonly WhaleEvent[]): WhaleEvent[] {
  if (incoming.length === 0) return existing;
  const seen = new Set<number>();
  for (const ev of existing) seen.add(ev.id);
  const uniqueIncoming: WhaleEvent[] = [];
  for (const ev of incoming) {
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    uniqueIncoming.push(ev);
  }
  if (uniqueIncoming.length === 0) return existing;
  uniqueIncoming.sort(compareWhaleEventsDesc);
  if (existing.length === 0) return capTieredWhaleEvents(uniqueIncoming);
  if (compareWhaleEventsDesc(uniqueIncoming[uniqueIncoming.length - 1]!, existing[0]!) < 0) {
    return capTieredWhaleEvents([...uniqueIncoming, ...existing]);
  }
  const merged: WhaleEvent[] = [];
  let inPos = 0;
  let exPos = 0;
  while (inPos < uniqueIncoming.length && exPos < existing.length) {
    if (compareWhaleEventsDesc(uniqueIncoming[inPos]!, existing[exPos]!) <= 0) {
      merged.push(uniqueIncoming[inPos]!);
      inPos += 1;
    } else {
      merged.push(existing[exPos]!);
      exPos += 1;
    }
  }
  while (inPos < uniqueIncoming.length) {
    merged.push(uniqueIncoming[inPos]!);
    inPos += 1;
  }
  while (exPos < existing.length) {
    merged.push(existing[exPos]!);
    exPos += 1;
  }
  return capTieredWhaleEvents(merged);
}

export interface WhaleBookSnapshot {
  readonly events: readonly WhaleEvent[];
  readonly summaries: ReadonlyMap<SymbolCode, WhaleStockSummary>;
  readonly watchedCount: number;
  readonly initialized: boolean;
  readonly availability: WhaleAvailability;
  readonly epoch: number;
}

export class WhaleBook {
  private events: WhaleEvent[] = [];
  private summaries = new Map<SymbolCode, WhaleStockSummary>();
  private watchedCount = 0;
  private initialized = false;
  private availability: WhaleAvailability = "ready";
  private epoch = 0;
  private maxEventId = 0;
  private pendingEvents: WhaleEvent[] = [];
  private pendingSummaries = new Map<SymbolCode, WhaleStockSummary>();
  private pendingWatchedCount: number | null = null;
  private rafId: number | null = null;
  private snapshot: WhaleBookSnapshot = {
    events: this.events,
    summaries: this.summaries,
    watchedCount: 0,
    initialized: false,
    availability: "ready",
    epoch: 0,
  };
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
        this.resetPending();
        if (this.unsubSocket !== null) {
          this.unsubSocket();
          this.unsubSocket = null;
        }
      }
    };
  }

  clear(): void {
    this.resetPending();
    this.events = [];
    this.summaries = new Map();
    this.watchedCount = 0;
    this.initialized = false;
    this.availability = "ready";
    this.epoch += 1;
    this.maxEventId = 0;
    this.publish();
  }

  private cancelPendingFrame(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private resetPending(): void {
    this.cancelPendingFrame();
    this.pendingEvents = [];
    this.pendingSummaries.clear();
    this.pendingWatchedCount = null;
  }

  private onEvent(event: WhaleSocketEvent): void {
    switch (event.type) {
      case "whale_snapshot": {
        this.resetPending();
        const prevEvents = this.events;
        const sortedEvents = normalizeWhaleEvents(event.events);
        this.events = capTieredWhaleEvents(sortedEvents);
        const nextSummaries = new Map<SymbolCode, WhaleStockSummary>();
        for (const s of event.summaries) nextSummaries.set(s.symbol, s);
        this.summaries = nextSummaries;
        this.watchedCount = event.watchedCount;
        let snapMaxId = 0;
        for (const ev of sortedEvents) {
          if (ev.id > snapMaxId) snapMaxId = ev.id;
        }
        const isEmptyReset = this.initialized && sortedEvents.length === 0 && event.summaries.length === 0;
        const isIdReset = this.initialized && hasSnapshotIdDiscontinuity(prevEvents, sortedEvents, this.maxEventId, snapMaxId);
        if (isEmptyReset || isIdReset) {
          this.epoch += 1;
          this.maxEventId = snapMaxId;
        } else if (snapMaxId > this.maxEventId) {
          this.maxEventId = snapMaxId;
        }
        this.availability = "ready";
        this.initialized = true;
        this.publish();
        return;
      }
      case "whale_tick": {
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
        return;
      }
      case "whale_unavailable": {
        if (event.reason === "interrupted") {
          this.cancelPendingFrame();
          const applied = this.applyPending();
          const shown = event.quiet ? "ready" : "interrupted";
          if (!applied && this.initialized && this.availability === shown) return;
          this.availability = shown;
          this.initialized = true;
          this.publish();
          return;
        }
        this.resetPending();
        const hadData = this.events.length > 0 || this.summaries.size > 0;
        if (!hadData && this.watchedCount === 0 && this.initialized && this.availability === event.reason) return;
        if (hadData) this.epoch += 1;
        this.events = [];
        this.summaries = new Map();
        this.watchedCount = 0;
        this.maxEventId = 0;
        this.availability = event.reason;
        this.initialized = true;
        this.publish();
        return;
      }
      case "whale_restored": {
        if (this.availability !== "interrupted") return;
        this.availability = "ready";
        this.initialized = true;
        this.publish();
        return;
      }
      default: {
        const exhaustive: never = event;
        return exhaustive;
      }
    }
  }

  private applyPending(): boolean {
    if (this.pendingEvents.length === 0 && this.pendingSummaries.size === 0) return false;
    const incoming = this.pendingEvents;
    this.pendingEvents = [];
    for (const ev of incoming) {
      if (ev.id > this.maxEventId) this.maxEventId = ev.id;
    }
    this.events = mergeWhaleEvents(this.events, incoming);
    const nextSummaries = new Map(this.summaries);
    for (const [symbol, summary] of this.pendingSummaries) nextSummaries.set(symbol, summary);
    this.pendingSummaries.clear();
    this.summaries = nextSummaries;
    if (this.pendingWatchedCount !== null) {
      this.watchedCount = this.pendingWatchedCount;
      this.pendingWatchedCount = null;
    }
    return true;
  }

  private flushPending(): void {
    if (!this.applyPending()) return;
    this.availability = "ready";
    this.initialized = true;
    this.publish();
  }

  private publish(): void {
    this.snapshot = {
      events: this.events,
      summaries: this.summaries,
      watchedCount: this.watchedCount,
      initialized: this.initialized,
      availability: this.availability,
      epoch: this.epoch,
    };
    for (const listener of this.listeners) listener();
  }
}
