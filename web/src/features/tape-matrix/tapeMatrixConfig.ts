import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { isStockCode } from "../../lib/symbol";

export type GridCols = "auto" | "2" | "3" | "4";
export type TapeDepth = "fit" | "5" | "10";

export interface TapeMatrixShow {
  readonly rate: boolean;
  readonly bars: boolean;
  readonly totals: boolean;
  readonly vi: boolean;
  readonly skip: boolean;
}

export interface TapeMatrixConfig {
  readonly cols: GridCols;
  readonly depth: TapeDepth;
  readonly show: TapeMatrixShow;
  readonly symbols: readonly SymbolCode[];
}

export const MAX_TAPE_MATRIX_SYMBOLS = 12;
export const DEFAULT_TAPE_MATRIX_COLS: GridCols = "auto";
export const DEFAULT_TAPE_MATRIX_DEPTH: TapeDepth = "fit";
export const DEFAULT_TAPE_MATRIX_SYMBOLS: readonly SymbolCode[] = ["005930"];
export const DEFAULT_TAPE_MATRIX_SHOW: TapeMatrixShow = Object.freeze({
  rate: true,
  bars: true,
  totals: true,
  vi: true,
  skip: false,
});

const STORAGE_PREFIX = "vally:tape-matrix:";

export function isGridCols(value: unknown): value is GridCols {
  return value === "auto" || value === "2" || value === "3" || value === "4";
}

export function isTapeDepth(value: unknown): value is TapeDepth {
  return value === "fit" || value === "5" || value === "10";
}

export function normalizeTapeMatrixShow(raw: unknown): TapeMatrixShow {
  if (typeof raw !== "object" || raw === null) return DEFAULT_TAPE_MATRIX_SHOW;
  const candidate = raw as Record<string, unknown>;
  return {
    rate: typeof candidate.rate === "boolean" ? candidate.rate : DEFAULT_TAPE_MATRIX_SHOW.rate,
    bars: typeof candidate.bars === "boolean" ? candidate.bars : DEFAULT_TAPE_MATRIX_SHOW.bars,
    totals: typeof candidate.totals === "boolean" ? candidate.totals : DEFAULT_TAPE_MATRIX_SHOW.totals,
    vi: typeof candidate.vi === "boolean" ? candidate.vi : DEFAULT_TAPE_MATRIX_SHOW.vi,
    skip: typeof candidate.skip === "boolean" ? candidate.skip : DEFAULT_TAPE_MATRIX_SHOW.skip,
  };
}

export function normalizeTapeMatrixSymbols(raw: unknown): readonly SymbolCode[] {
  if (!Array.isArray(raw)) return DEFAULT_TAPE_MATRIX_SYMBOLS;
  const seen = new Set<SymbolCode>();
  const valid: SymbolCode[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    if (!isStockCode(code) || seen.has(code)) continue;
    seen.add(code);
    valid.push(code);
    if (valid.length >= MAX_TAPE_MATRIX_SYMBOLS) break;
  }
  return valid;
}

export function defaultTapeMatrixConfig(): TapeMatrixConfig {
  return {
    cols: DEFAULT_TAPE_MATRIX_COLS,
    depth: DEFAULT_TAPE_MATRIX_DEPTH,
    show: DEFAULT_TAPE_MATRIX_SHOW,
    symbols: DEFAULT_TAPE_MATRIX_SYMBOLS,
  };
}

export function normalizeTapeMatrixConfig(raw: unknown): TapeMatrixConfig {
  if (typeof raw !== "object" || raw === null) return defaultTapeMatrixConfig();
  const candidate = raw as Record<string, unknown>;
  return {
    cols: isGridCols(candidate.cols) ? candidate.cols : DEFAULT_TAPE_MATRIX_COLS,
    depth: isTapeDepth(candidate.depth) ? candidate.depth : DEFAULT_TAPE_MATRIX_DEPTH,
    show: normalizeTapeMatrixShow(candidate.show),
    symbols: normalizeTapeMatrixSymbols(candidate.symbols),
  };
}

export function loadTapeMatrixConfig(id: WindowId): TapeMatrixConfig {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    if (!raw) return defaultTapeMatrixConfig();
    return normalizeTapeMatrixConfig(JSON.parse(raw));
  } catch {
    return defaultTapeMatrixConfig();
  }
}

export function saveTapeMatrixConfig(id: WindowId, config: Partial<TapeMatrixConfig> & Pick<TapeMatrixConfig, "cols" | "symbols">): void {
  try {
    const normalized = normalizeTapeMatrixConfig(config);
    localStorage.setItem(`${STORAGE_PREFIX}${id}`, JSON.stringify(normalized));
  } catch {
  }
}
