export const WANT_DEBOUNCE_MS = 50;
export const MAX_WANTED_SYMBOLS = 1000;

export const WANT_PRIORITY = {
  book: 0,
  trades: 1,
  bars: 2,
  other: 3,
  watch: 4,
  screener: 5,
} as const;
export type WantPriority = (typeof WANT_PRIORITY)[keyof typeof WANT_PRIORITY];

const WANT_SYMBOL = /^[A-Z0-9:]{1,12}$/;

export interface SeatWantsDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface WantOptions {
  readonly keepHidden?: boolean;
}

interface Want {
  readonly symbol: string;
  readonly priority: WantPriority;
  readonly order: number;
  readonly keepHidden: boolean;
}

export function sameSymbols(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((symbol, index) => symbol === b[index]);
}

export class SeatWants {
  private readonly wants = new Set<Want>();
  private nextOrder = 0;
  private timer: unknown = null;
  private sent: readonly string[] = [];
  private sentHidden: readonly string[] = [];
  private suspended = false;

  constructor(
    private readonly send: (symbols: readonly string[], hiddenSymbols: readonly string[]) => void,
    private readonly deps: SeatWantsDeps,
  ) {}

  add(symbol: string, priority: WantPriority, options?: WantOptions): () => void {
    if (!WANT_SYMBOL.test(symbol)) return () => {};
    const want: Want = { symbol, priority, order: this.nextOrder++, keepHidden: options?.keepHidden === true };
    this.wants.add(want);
    this.schedule();
    return () => {
      if (this.wants.delete(want)) this.schedule();
    };
  }

  suspend(on: boolean): void {
    if (this.suspended === on) return;
    this.suspended = on;
    this.schedule();
  }

  list(): string[] {
    return this.ranked(() => true);
  }

  hiddenList(): string[] {
    return this.ranked((want) => want.keepHidden);
  }

  private ranked(predicate: (want: Want) => boolean): string[] {
    const best = new Map<string, Want>();
    for (const want of this.wants) {
      if (!predicate(want)) continue;
      const known = best.get(want.symbol);
      if (!known || want.priority < known.priority || (want.priority === known.priority && want.order < known.order)) best.set(want.symbol, want);
    }
    return [...best.values()]
      .sort((a, b) => a.priority - b.priority || a.order - b.order)
      .slice(0, MAX_WANTED_SYMBOLS)
      .map((want) => want.symbol);
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      const next = this.suspended ? [] : this.list();
      const nextHidden = this.suspended ? [] : this.hiddenList();
      if (sameSymbols(next, this.sent) && sameSymbols(nextHidden, this.sentHidden)) return;
      this.sent = next;
      this.sentHidden = nextHidden;
      this.send(next, nextHidden);
    }, WANT_DEBOUNCE_MS);
  }
}

export const browserSeatWantsDeps: SeatWantsDeps = { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };
