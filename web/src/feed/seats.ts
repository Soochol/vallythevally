export const WANT_DEBOUNCE_MS = 50;
export const MAX_WANTED_SYMBOLS = 1000;

export const WANT_PRIORITY = {
  book: 0,
  trades: 1,
  bars: 2,
  other: 3,
  watch: 4,
} as const;
export type WantPriority = (typeof WANT_PRIORITY)[keyof typeof WANT_PRIORITY];

const WANT_SYMBOL = /^[A-Z0-9:]{1,12}$/;

export interface SeatWantsDeps {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface WorkspaceSeats {
  readonly windows: readonly { readonly symbol: string; readonly priority: WantPriority }[];
  readonly watched: readonly string[];
}

export const NO_WORKSPACE_SEATS: WorkspaceSeats = { windows: [], watched: [] };

interface Want {
  readonly symbol: string;
  readonly priority: WantPriority;
  readonly order: number;
}

export function sameSymbols(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((symbol, index) => symbol === b[index]);
}

export class SeatWants {
  private readonly wants = new Set<Want>();
  private nextOrder = 0;
  private timer: unknown = null;
  private sent: readonly string[] = [];
  private sentWindows = 0;
  private sentBooks: readonly string[] = [];
  private held: readonly string[] = [];
  private workspace: WorkspaceSeats = NO_WORKSPACE_SEATS;

  constructor(
    private readonly send: (symbols: readonly string[], held: readonly string[], windows: number, books: readonly string[]) => void,
    private readonly deps: SeatWantsDeps,
  ) {}

  add(symbol: string, priority: WantPriority): () => void {
    if (!WANT_SYMBOL.test(symbol)) return () => {};
    const want: Want = { symbol, priority, order: this.nextOrder++ };
    this.wants.add(want);
    this.schedule();
    return () => {
      if (this.wants.delete(want)) this.schedule();
    };
  }

  keepWorkspace(seats: WorkspaceSeats): void {
    this.workspace = seats;
    this.schedule();
  }

  list(): string[] {
    return this.ranked().map((want) => want.symbol);
  }

  private ranked(): Want[] {
    const kept = this.workspace.windows.filter(({ symbol }) => WANT_SYMBOL.test(symbol)).map((seat, index): Want => ({ ...seat, order: this.nextOrder + index }));
    const best = new Map<string, Want>();
    for (const want of [...this.wants, ...kept]) {
      const known = best.get(want.symbol);
      if (!known || want.priority < known.priority || (want.priority === known.priority && want.order < known.order)) best.set(want.symbol, want);
    }
    return [...best.values()]
      .sort((a, b) => a.priority - b.priority || a.order - b.order)
      .slice(0, MAX_WANTED_SYMBOLS);
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      const ranked = this.ranked();
      const next = ranked.map((want) => want.symbol);
      const windows = ranked.filter((want) => want.priority < WANT_PRIORITY.watch).length;
      const books = ranked.filter((want) => want.priority === WANT_PRIORITY.book).map((want) => want.symbol);
      if (windows === this.sentWindows && sameSymbols(next, this.sent) && sameSymbols(books, this.sentBooks)) return;
      const wanted = new Set(next);
      const justLeft = this.sent.filter((symbol) => !wanted.has(symbol));
      const left = [...justLeft, ...this.held.filter((symbol) => !wanted.has(symbol))];
      const watched = new Set(this.workspace.watched);
      this.held = [...left.filter((symbol) => watched.has(symbol)), ...left.filter((symbol) => !watched.has(symbol))].slice(0, MAX_WANTED_SYMBOLS - next.length);
      this.sent = next;
      this.sentWindows = windows;
      this.sentBooks = books;
      this.send(next, this.held, windows, books);
    }, WANT_DEBOUNCE_MS);
  }
}

export const browserSeatWantsDeps: SeatWantsDeps = { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };
