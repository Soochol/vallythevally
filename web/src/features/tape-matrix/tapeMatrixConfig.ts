import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TapeMatrixCols } from "../../api/generated/TapeMatrixCols";
import type { TapeMatrixDepth } from "../../api/generated/TapeMatrixDepth";
import type { TapeMatrixShow } from "../../api/generated/TapeMatrixShow";
import type { WindowId } from "../../layout/kinds";
import { isStockCode } from "../../lib/symbol";

export type GridCols = TapeMatrixCols;
export type TapeDepth = TapeMatrixDepth;
export type { TapeMatrixCols, TapeMatrixDepth, TapeMatrixShow };

export interface TapeMatrixConfig {
  readonly cols: GridCols;
  readonly depth: TapeDepth;
  readonly show: TapeMatrixShow;
  readonly symbols: readonly SymbolCode[];
}

export interface TapeMatrixFields {
  readonly symbols?: readonly SymbolCode[];
  readonly cols?: TapeMatrixCols;
  readonly depth?: TapeMatrixDepth;
  readonly show?: TapeMatrixShow;
}

export interface StoredTapeMatrixFields {
  symbols?: SymbolCode[];
  cols?: TapeMatrixCols;
  depth?: TapeMatrixDepth;
  show?: TapeMatrixShow;
}

export type TapeMatrixWindowPatch = TapeMatrixFields;

export type TapeMatrixAddResult = "added" | "duplicate" | "invalid" | "limit";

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

export function isTapeMatrixShow(value: unknown): value is TapeMatrixShow {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.rate === "boolean" &&
    typeof candidate.bars === "boolean" &&
    typeof candidate.totals === "boolean" &&
    typeof candidate.vi === "boolean" &&
    typeof candidate.skip === "boolean"
  );
}

export function isDefaultTapeMatrixShow(show: TapeMatrixShow): boolean {
  return (
    show.rate === DEFAULT_TAPE_MATRIX_SHOW.rate &&
    show.bars === DEFAULT_TAPE_MATRIX_SHOW.bars &&
    show.totals === DEFAULT_TAPE_MATRIX_SHOW.totals &&
    show.vi === DEFAULT_TAPE_MATRIX_SHOW.vi &&
    show.skip === DEFAULT_TAPE_MATRIX_SHOW.skip
  );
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

export function normalizeTapeMatrixShowOption(show: TapeMatrixShow | null | undefined): TapeMatrixShow | undefined {
  if (show === null || show === undefined || isDefaultTapeMatrixShow(show)) return undefined;
  return { rate: show.rate, bars: show.bars, totals: show.totals, vi: show.vi, skip: show.skip };
}

export function cleanTapeMatrixSymbols(raw: readonly unknown[]): SymbolCode[] {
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

export function normalizeTapeMatrixSymbols(raw: unknown): readonly SymbolCode[] {
  if (!Array.isArray(raw)) return DEFAULT_TAPE_MATRIX_SYMBOLS;
  return cleanTapeMatrixSymbols(raw);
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

export function isTapeMatrixDraftFields(w: Record<string, unknown>): boolean {
  const absent = (v: unknown): boolean => v === undefined || v === null;
  if (!absent(w.symbols)) {
    if (!Array.isArray(w.symbols) || w.symbols.length > MAX_TAPE_MATRIX_SYMBOLS) return false;
    const seen = new Set<string>();
    for (const item of w.symbols) {
      if (typeof item !== "string" || !isStockCode(item) || seen.has(item)) return false;
      seen.add(item);
    }
  }
  if (!absent(w.cols) && !isGridCols(w.cols)) return false;
  if (!absent(w.depth) && !isTapeDepth(w.depth)) return false;
  if (!absent(w.show) && !isTapeMatrixShow(w.show)) return false;
  return true;
}

export function restoreTapeMatrixFields(raw: TapeMatrixFields): StoredTapeMatrixFields {
  const out: StoredTapeMatrixFields = {};
  if (raw.symbols !== undefined) out.symbols = cleanTapeMatrixSymbols(raw.symbols);
  if (raw.cols !== undefined && isGridCols(raw.cols) && raw.cols !== DEFAULT_TAPE_MATRIX_COLS) out.cols = raw.cols;
  if (raw.depth !== undefined && isTapeDepth(raw.depth) && raw.depth !== DEFAULT_TAPE_MATRIX_DEPTH) out.depth = raw.depth;
  const show = normalizeTapeMatrixShowOption(raw.show);
  if (show !== undefined) out.show = show;
  return out;
}

export function resolveTapeMatrixConfig(fields: TapeMatrixFields | undefined): TapeMatrixConfig {
  if (!fields) return defaultTapeMatrixConfig();
  return {
    cols: fields.cols !== undefined && isGridCols(fields.cols) ? fields.cols : DEFAULT_TAPE_MATRIX_COLS,
    depth: fields.depth !== undefined && isTapeDepth(fields.depth) ? fields.depth : DEFAULT_TAPE_MATRIX_DEPTH,
    show: fields.show !== undefined ? normalizeTapeMatrixShow(fields.show) : DEFAULT_TAPE_MATRIX_SHOW,
    symbols: fields.symbols !== undefined ? fields.symbols : DEFAULT_TAPE_MATRIX_SYMBOLS,
  };
}

export function hasStoredTapeMatrixFields(fields: TapeMatrixFields | undefined): boolean {
  if (!fields) return false;
  return (
    fields.symbols !== undefined ||
    fields.cols !== undefined ||
    fields.depth !== undefined ||
    fields.show !== undefined
  );
}

function sameSymbols(a: readonly SymbolCode[] | undefined, b: readonly SymbolCode[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((code, index) => code === b[index]);
}

function sameShow(a: TapeMatrixShow | undefined, b: TapeMatrixShow | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.rate === b.rate && a.bars === b.bars && a.totals === b.totals && a.vi === b.vi && a.skip === b.skip;
}

export function patchTapeMatrixFields(
  current: TapeMatrixFields,
  patch: TapeMatrixWindowPatch,
): StoredTapeMatrixFields & { changed: boolean } {
  const nextSymbols = patch.symbols !== undefined ? cleanTapeMatrixSymbols(patch.symbols) : current.symbols ? [...current.symbols] : undefined;
  const rawCols = patch.cols !== undefined ? patch.cols : current.cols;
  const nextCols = rawCols !== undefined && isGridCols(rawCols) && rawCols !== DEFAULT_TAPE_MATRIX_COLS ? rawCols : undefined;
  const rawDepth = patch.depth !== undefined ? patch.depth : current.depth;
  const nextDepth = rawDepth !== undefined && isTapeDepth(rawDepth) && rawDepth !== DEFAULT_TAPE_MATRIX_DEPTH ? rawDepth : undefined;
  const nextShow = normalizeTapeMatrixShowOption(patch.show !== undefined ? patch.show : current.show);

  const changed =
    !sameSymbols(current.symbols, nextSymbols) ||
    current.cols !== nextCols ||
    current.depth !== nextDepth ||
    !sameShow(current.show, nextShow);

  return {
    changed,
    ...(nextSymbols !== undefined ? { symbols: nextSymbols } : {}),
    ...(nextCols !== undefined ? { cols: nextCols } : {}),
    ...(nextDepth !== undefined ? { depth: nextDepth } : {}),
    ...(nextShow !== undefined ? { show: nextShow } : {}),
  };
}

export function addSymbolToTapeMatrixFields(
  current: TapeMatrixFields,
  code: SymbolCode,
): { readonly result: TapeMatrixAddResult; readonly symbols?: SymbolCode[] } {
  const normalized = code.trim().toUpperCase();
  if (!isStockCode(normalized)) return { result: "invalid" };
  const existing = current.symbols ?? DEFAULT_TAPE_MATRIX_SYMBOLS;
  if (existing.includes(normalized)) return { result: "duplicate" };
  if (existing.length >= MAX_TAPE_MATRIX_SYMBOLS) return { result: "limit" };
  return { result: "added", symbols: [...existing, normalized] };
}

export function readLegacyTapeMatrixConfig(id: WindowId): TapeMatrixConfig | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    if (!raw) return null;
    return normalizeTapeMatrixConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function takeLegacyTapeMatrixConfig(id: WindowId): TapeMatrixConfig | null {
  const config = readLegacyTapeMatrixConfig(id);
  if (config === null) return null;
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${id}`);
  } catch {
    return config;
  }
  return config;
}
