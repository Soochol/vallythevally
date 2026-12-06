import type { SymbolCode } from "../../api/generated/SymbolCode";

export interface StockListContext {
  readonly symbols: readonly SymbolCode[];
  readonly index: number;
  readonly swipeEnabled: boolean;
  readonly positionLabel: string | null;
}

export function parseListSymbolsFromSearch(search: string): readonly SymbolCode[] {
  const raw = new URLSearchParams(search).get("list");
  if (!raw) return [];
  const seen = new Set<string>();
  const out: SymbolCode[] = [];
  for (const part of raw.split(",")) {
    const code = part.trim();
    if (code === "" || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

export function resolveStockListContext(
  contextSymbols: readonly SymbolCode[] | undefined,
  search: string,
  currentSymbol: SymbolCode,
): StockListContext {
  const fromContext = contextSymbols && contextSymbols.length > 0 ? contextSymbols : null;
  const symbols = fromContext ?? parseListSymbolsFromSearch(search);
  const index = symbols.indexOf(currentSymbol);
  const swipeEnabled = symbols.length > 1 && index >= 0;
  return {
    symbols,
    index,
    swipeEnabled,
    positionLabel: swipeEnabled ? `${index + 1}/${symbols.length}` : null,
  };
}

export function stepStockListSymbol(
  context: StockListContext,
  delta: -1 | 1,
): SymbolCode | null {
  if (!context.swipeEnabled) return null;
  const nextIndex = context.index + delta;
  if (nextIndex < 0 || nextIndex >= context.symbols.length) return null;
  return context.symbols[nextIndex] ?? null;
}
