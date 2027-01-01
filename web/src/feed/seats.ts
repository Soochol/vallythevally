import type { BookVenue, VenueBookWant } from "../vault/protocol";
import { NO_DEMAND, sameDemand, type SymbolDemand, wantedSymbols } from "../vault/symbolDemand";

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
const STOCK_SYMBOL = /^[A-Z0-9]{6}$/;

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
  readonly venueBook?: BookVenue;
}

export class SeatWants {
  private readonly wants = new Set<Want>();
  private nextOrder = 0;
  private timer: unknown = null;
  private sent: SymbolDemand = NO_DEMAND;
  private workspace: WorkspaceSeats = NO_WORKSPACE_SEATS;

  constructor(
    private readonly send: (demand: SymbolDemand) => void,
    private readonly deps: SeatWantsDeps,
  ) {}

  add(symbol: string, priority: WantPriority, venueBook?: BookVenue): () => void {
    if (!WANT_SYMBOL.test(symbol)) return () => {};
    const want: Want = venueBook !== undefined ? { symbol, priority, order: this.nextOrder++, venueBook } : { symbol, priority, order: this.nextOrder++ };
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
      const symbolsOf = (wants: readonly Want[]): string[] => wants.map((want) => want.symbol);
      const windows = symbolsOf(ranked.filter((want) => want.priority < WANT_PRIORITY.watch));
      const watched = symbolsOf(ranked.filter((want) => want.priority >= WANT_PRIORITY.watch));
      const books = symbolsOf(ranked.filter((want) => want.priority === WANT_PRIORITY.book));
      const wanted = new Set([...windows, ...watched]);
      const seenVenueBooks = new Set<string>();
      const venueBooks: VenueBookWant[] = [];
      for (const want of [...this.wants].sort((a, b) => a.order - b.order)) {
        if (want.priority !== WANT_PRIORITY.book || want.venueBook === undefined || !STOCK_SYMBOL.test(want.symbol) || !wanted.has(want.symbol)) continue;
        const key = `${want.symbol}|${want.venueBook}`;
        if (seenVenueBooks.has(key)) continue;
        seenVenueBooks.add(key);
        venueBooks.push({ symbol: want.symbol, venue: want.venueBook });
        if (venueBooks.length >= MAX_WANTED_SYMBOLS) break;
      }
      const next: SymbolDemand = { windows, watched, held: this.sent.held, books, venueBooks };
      if (sameDemand(next, this.sent)) return;
      const left = [...wantedSymbols(this.sent), ...this.sent.held].filter((symbol) => !wanted.has(symbol));
      const inWorkspace = new Set(this.workspace.watched);
      const held = [...left.filter((symbol) => inWorkspace.has(symbol)), ...left.filter((symbol) => !inWorkspace.has(symbol))].slice(0, MAX_WANTED_SYMBOLS - ranked.length);
      this.sent = { ...next, held };
      this.send(this.sent);
    }, WANT_DEBOUNCE_MS);
  }
}

export const browserSeatWantsDeps: SeatWantsDeps = { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) };
