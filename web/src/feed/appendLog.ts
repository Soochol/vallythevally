import { RingCache } from "./hub";
import type { HubFrameKind } from "./protocol";

export interface AppendAlignment<T> {
  readonly missing: readonly T[];
  readonly ahead: readonly T[];
}

export function alignAppend<T>(shown: readonly T[], incoming: readonly T[], equals: (a: T, b: T) => boolean): AppendAlignment<T> | null {
  let best: { readonly shift: number; readonly overlap: number } | null = null;
  for (let shift = shown.length - 1; shift > -incoming.length; shift--) {
    const from = Math.max(0, shift);
    const to = Math.min(shown.length, shift + incoming.length);
    if (best !== null && to - from <= best.overlap) continue;
    let at = from;
    while (at < to && equals(shown[at]!, incoming[at - shift]!)) at += 1;
    if (at === to) best = { shift, overlap: to - from };
  }
  if (best === null) return null;
  const incomingEnd = best.shift + incoming.length;
  return { missing: incoming.slice(Math.max(0, shown.length - best.shift)), ahead: shown.slice(incomingEnd) };
}

export interface AppendSink<T> {
  emit(items: readonly T[]): void;
  gap(): void;
}

export class AppendLog<T extends { readonly atMs: number }> {
  readonly shown: RingCache<T>;
  private writer: AppendReader<T> | null = null;
  private waiting: AppendReader<T> | null = null;
  private started = false;

  constructor(
    capacity: number,
    readonly equals: (a: T, b: T) => boolean,
    readonly openedAtMs: number,
  ) {
    this.shown = new RingCache<T>(capacity);
  }

  attach(reader: AppendReader<T>): boolean {
    const first = !this.started;
    this.started = true;
    if (this.writer === null) this.writer = reader;
    else this.waiting = reader;
    return first;
  }

  writes(reader: AppendReader<T>): boolean {
    return this.writer === reader;
  }

  detach(reader: AppendReader<T>, interrupted: boolean): void {
    if (this.waiting === reader) this.waiting = null;
    if (this.writer !== reader) return;
    this.writer = this.waiting;
    this.waiting = null;
    this.writer?.takeOver(interrupted);
  }
}

export class AppendReader<T extends { readonly atMs: number }> {
  private joining: boolean;
  private history: readonly T[] = [];
  private fresh: T[] = [];
  private ahead: readonly T[] = [];
  private tookOverIntact = false;

  constructor(
    private readonly log: AppendLog<T>,
    private readonly sink: AppendSink<T>,
  ) {
    this.joining = !log.attach(this);
  }

  receive(kind: HubFrameKind, items: readonly T[]): void {
    if (!this.joining) return this.follow(items);
    if (kind === "delta") this.fresh.push(...items);
    else {
      this.history = items;
      this.fresh = [];
    }
    this.join();
  }

  get isJoining(): boolean {
    return this.joining;
  }

  takeOver(interrupted: boolean): void {
    if (!this.joining) return;
    this.tookOverIntact = !interrupted && this.history.length + this.fresh.length === 0;
    this.join();
  }

  close(interrupted: boolean): void {
    this.log.detach(this, interrupted);
  }

  private follow(items: readonly T[]): void {
    const unseen = this.withoutAhead(items);
    if (unseen.length === 0) return;
    this.log.shown.pushMany(unseen);
    this.sink.emit(unseen);
  }

  private withoutAhead(items: readonly T[]): readonly T[] {
    let at = 0;
    while (at < items.length && this.ahead.length > 0) {
      const item = items[at]!;
      const match = this.ahead.findIndex((seen) => this.log.equals(seen, item));
      if (match < 0) {
        this.ahead = [];
        break;
      }
      this.ahead = this.ahead.slice(match + 1);
      at += 1;
    }
    return at === 0 ? items : items.slice(at);
  }

  private join(): void {
    const held = [...this.history, ...this.fresh];
    if (held.length === 0) return;
    const shown = this.log.shown.toArray();
    const writes = this.log.writes(this);
    if (shown.length === 0) {
      const sinceOpened = held.filter((item, at) => at >= this.history.length || item.atMs >= this.log.openedAtMs);
      if (sinceOpened.length === 0 && !writes) return;
      this.settle([]);
      this.log.shown.pushMany(held);
      if (sinceOpened.length > 0) this.sink.emit(sinceOpened);
      return;
    }
    const aligned = alignAppend(shown, held, this.log.equals);
    if (aligned !== null) {
      if (aligned.missing.length === 0 && !writes) return;
      this.settle(aligned.ahead);
      this.follow(aligned.missing);
      return;
    }
    if (!writes) return;
    this.settle(shown);
    if (!this.tookOverIntact || this.history.length > 0) {
      this.log.shown.pushMany(this.history);
      this.sink.gap();
    }
    this.follow(this.fresh);
  }

  private settle(ahead: readonly T[]): void {
    this.joining = false;
    this.ahead = ahead;
  }
}
