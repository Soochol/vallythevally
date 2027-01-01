import type { EngineAppCommand, VenueBookWant } from "./protocol";

type WantSymbols = Extract<EngineAppCommand, { type: "want_symbols" }>;

export interface SymbolDemand {
  readonly windows: readonly string[];
  readonly watched: readonly string[];
  readonly held: readonly string[];
  readonly books: readonly string[];
  readonly venueBooks: readonly VenueBookWant[];
}

export interface TabDemand {
  readonly demand: SymbolDemand;
  readonly hidden: boolean;
}

export const NO_DEMAND: SymbolDemand = { windows: [], watched: [], held: [], books: [], venueBooks: [] };

export const wantedSymbols = ({ windows, watched }: SymbolDemand): string[] => [...windows, ...watched];

const sameSymbols = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((symbol, index) => symbol === b[index]);

const sameVenueBooks = (a: readonly VenueBookWant[], b: readonly VenueBookWant[]): boolean =>
  a.length === b.length && a.every((book, index) => book.symbol === b[index]?.symbol && book.venue === b[index]?.venue);

export const sameDemand = (a: SymbolDemand, b: SymbolDemand): boolean =>
  sameSymbols(a.windows, b.windows) && sameSymbols(a.watched, b.watched) && sameSymbols(a.held, b.held) && sameSymbols(a.books, b.books) && sameVenueBooks(a.venueBooks, b.venueBooks);

const extrasOf = ({ held, books, venueBooks }: SymbolDemand): Pick<WantSymbols, "held" | "bookSymbols" | "venueBooks"> => ({
  ...(held.length > 0 ? { held } : {}),
  ...(books.length > 0 ? { bookSymbols: books } : {}),
  ...(venueBooks.length > 0 ? { venueBooks } : {}),
});

export function demandFromTab({ symbols, held = [], bookSymbols = [], venueBooks = [], windows = 0 }: WantSymbols): SymbolDemand {
  return { windows: symbols.slice(0, windows), watched: symbols.slice(windows), held, books: bookSymbols, venueBooks };
}

export function demandToWorker({ demand, hidden }: TabDemand): WantSymbols {
  const { windows } = demand;
  return { type: "want_symbols", symbols: wantedSymbols(demand), ...extrasOf(demand), ...(windows.length > 0 ? { windows: windows.length } : {}), ...(hidden ? { hidden } : {}) };
}

export function demandToEngine(demand: SymbolDemand): Omit<WantSymbols, "hidden"> {
  const { windows, watched } = demand;
  return { type: "want_symbols", symbols: wantedSymbols(demand), ...extrasOf(demand), ...(watched.length > 0 ? { windows: windows.length } : {}) };
}

export function demandOfTabs(tabs: readonly TabDemand[]): SymbolDemand {
  const shownFirst = [...tabs.filter(({ hidden }) => !hidden), ...tabs.filter(({ hidden }) => hidden)].map(({ demand }) => demand);
  const windows = new Set(shownFirst.flatMap((demand) => demand.windows));
  const watched = new Set(tabs.flatMap(({ demand, hidden }) => (hidden ? [] : demand.watched)).filter((symbol) => !windows.has(symbol)));
  const wants = (symbol: string): boolean => windows.has(symbol) || watched.has(symbol);
  const held = new Set(tabs.flatMap(({ demand, hidden }) => (hidden ? [...demand.watched, ...demand.held] : demand.held)).filter((symbol) => !wants(symbol)));
  const books = new Set(tabs.flatMap(({ demand }) => demand.books).filter(wants));
  const venueBooks = new Map(shownFirst.flatMap((demand) => demand.venueBooks).filter(({ symbol }) => windows.has(symbol)).map((book) => [`${book.symbol}|${book.venue}`, book]));
  return { windows: [...windows], watched: [...watched], held: [...held], books: [...books], venueBooks: [...venueBooks.values()] };
}
