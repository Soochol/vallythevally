import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TapeMatrixCols } from "../../api/generated/TapeMatrixCols";
import type { TapeMatrixDepth } from "../../api/generated/TapeMatrixDepth";
import type { TapeMatrixShow } from "../../api/generated/TapeMatrixShow";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../kinds";
import { isStockCode } from "../../lib/symbol";
import { isVenue } from "../../lib/venue";

export type { TapeMatrixShow };

export type TapeCell = { readonly symbol: SymbolCode; readonly venue?: Venue } | null;

export interface TapeGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly TapeCell[];
}

interface TapeMatrixConfig {
  readonly grid: TapeGrid;
  readonly show: TapeMatrixShow;
}

export interface TapeMatrixFields {
  readonly grid?: TapeGrid;
  readonly show?: TapeMatrixShow;
  readonly symbols?: readonly SymbolCode[];
  readonly cols?: TapeMatrixCols;
  readonly depth?: TapeMatrixDepth;
}

export interface StoredTapeMatrixFields {
  grid?: TapeGrid;
  show?: TapeMatrixShow;
}

export interface TapeMatrixWindowPatch {
  readonly grid?: TapeGrid;
  readonly show?: TapeMatrixShow;
}

export type TapeMatrixAddResult = "added" | "full" | "invalid";

export const MAX_TAPE_COLS = 10;
export const MAX_TAPE_ROWS = 5;
export const MAX_TAPE_CELLS = MAX_TAPE_COLS * MAX_TAPE_ROWS;
export const DEFAULT_TAPE_GRID: TapeGrid = Object.freeze({ cols: 2, rows: 2, cells: Object.freeze([]) });
export const DEFAULT_TAPE_MATRIX_SHOW: TapeMatrixShow = Object.freeze({
  rate: true,
  bars: true,
  totals: true,
  vi: true,
  skip: false,
  divider: true,
});

const MAX_LEGACY_SYMBOLS = 12;
const LEGACY_AUTO_COLS: TapeMatrixCols = "auto";
const STORAGE_PREFIX = "vally:tape-matrix:";
const SHOW_KEYS = ["rate", "bars", "totals", "vi", "skip", "divider"] as const satisfies readonly (keyof TapeMatrixShow)[];
const LEGACY_COLS: readonly TapeMatrixCols[] = ["auto", "2", "3", "4"];
const LEGACY_DEPTHS: readonly TapeMatrixDepth[] = ["fit", "5", "10"];

const isVenueValue = (value: unknown): value is Venue => typeof value === "string" && isVenue(value);
const isLegacyCols = (value: unknown): value is TapeMatrixCols => LEGACY_COLS.includes(value as TapeMatrixCols);
const isLegacyDepth = (value: unknown): value is TapeMatrixDepth => LEGACY_DEPTHS.includes(value as TapeMatrixDepth);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const absent = (value: unknown): boolean => value === undefined || value === null;
const inRange = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

export function isStoredTapeMatrixShow(value: unknown): value is Partial<TapeMatrixShow> {
  if (!isRecord(value)) return false;
  return SHOW_KEYS.every((key) => value[key] === undefined || typeof value[key] === "boolean");
}

export function isDefaultTapeMatrixShow(show: TapeMatrixShow): boolean {
  return SHOW_KEYS.every((key) => show[key] === DEFAULT_TAPE_MATRIX_SHOW[key]);
}

export function normalizeTapeMatrixShow(raw: unknown): TapeMatrixShow {
  if (!isRecord(raw)) return DEFAULT_TAPE_MATRIX_SHOW;
  const next = { ...DEFAULT_TAPE_MATRIX_SHOW };
  for (const key of SHOW_KEYS) {
    const value = raw[key];
    if (typeof value === "boolean") next[key] = value;
  }
  return next;
}

export function normalizeTapeMatrixShowOption(show: TapeMatrixShow | null | undefined): TapeMatrixShow | undefined {
  if (show === null || show === undefined || isDefaultTapeMatrixShow(show)) return undefined;
  return normalizeTapeMatrixShow(show);
}

function trimmed(cells: readonly TapeCell[]): readonly TapeCell[] {
  let end = cells.length;
  while (end > 0 && cells[end - 1] === null) end -= 1;
  return end === cells.length ? cells : cells.slice(0, end);
}

function dimensionsFitting(count: number, cols: number): { cols: number; rows: number } {
  let width = cols;
  while (Math.ceil(count / width) > MAX_TAPE_ROWS && width < MAX_TAPE_COLS) width += 1;
  return { cols: width, rows: Math.ceil(count / width) };
}

export function gridFromLegacy(symbols: readonly SymbolCode[] | undefined, cols: TapeMatrixCols | undefined): TapeGrid {
  const codes = cleanLegacySymbols(symbols ?? []);
  if (codes.length === 0) return DEFAULT_TAPE_GRID;
  const wanted = cols === undefined || cols === LEGACY_AUTO_COLS ? Math.ceil(Math.sqrt(codes.length)) : Number(cols);
  const { cols: width, rows } = dimensionsFitting(codes.length, wanted);
  return { cols: width, rows, cells: codes.map((symbol) => ({ symbol })) };
}

function cleanLegacySymbols(raw: readonly unknown[]): SymbolCode[] {
  const valid: SymbolCode[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    if (isStockCode(code)) valid.push(code);
    if (valid.length >= MAX_TAPE_CELLS) break;
  }
  return valid;
}

function sameCell(a: TapeCell | undefined, b: TapeCell | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return a.symbol === b.symbol && a.venue === b.venue;
}

function sameTapeGrid(a: TapeGrid | undefined, b: TapeGrid | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const left = trimmed(a.cells);
  const right = trimmed(b.cells);
  return a.cols === b.cols && a.rows === b.rows && left.length === right.length && left.every((cell, index) => sameCell(cell, right[index]));
}

function isCellValid(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !isStockCode(value.symbol)) return false;
  return absent(value.venue) || isVenueValue(value.venue);
}

function isTapeGrid(value: unknown): value is TapeGrid {
  if (!isRecord(value) || !inRange(value.cols, MAX_TAPE_COLS) || !inRange(value.rows, MAX_TAPE_ROWS)) return false;
  return Array.isArray(value.cells) && value.cells.length <= MAX_TAPE_CELLS && value.cells.every(isCellValid);
}

function sanitizeGrid(raw: unknown): TapeGrid | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.cells)) return undefined;
  const cols = inRange(raw.cols, MAX_TAPE_COLS) ? raw.cols : DEFAULT_TAPE_GRID.cols;
  const rows = inRange(raw.rows, MAX_TAPE_ROWS) ? raw.rows : DEFAULT_TAPE_GRID.rows;
  const cells = raw.cells.slice(0, MAX_TAPE_CELLS).map((item): TapeCell => {
    if (!isRecord(item) || typeof item.symbol !== "string") return null;
    const symbol = item.symbol.trim().toUpperCase();
    if (!isStockCode(symbol)) return null;
    return isVenueValue(item.venue) ? { symbol, venue: item.venue } : { symbol };
  });
  return { cols, rows, cells: trimmed(cells) };
}

function visibleCount(grid: TapeGrid): number {
  return grid.cols * grid.rows;
}

export function firstEmptyCell(grid: TapeGrid, from = 0): number | null {
  const count = visibleCount(grid);
  const start = Math.max(0, Math.trunc(from)) % count;
  for (let step = 0; step < count; step += 1) {
    const index = (start + step) % count;
    if (!grid.cells[index]) return index;
  }
  return null;
}

export function putSymbol(grid: TapeGrid, index: number, symbol: SymbolCode, venue?: Venue | null): TapeGrid {
  const code = symbol.trim().toUpperCase();
  if (!Number.isInteger(index) || index < 0 || index >= visibleCount(grid) || !isStockCode(code)) return grid;
  const kept = grid.cells[index]?.venue;
  const nextVenue = venue === undefined ? kept : (venue ?? undefined);
  const cell: TapeCell = nextVenue === undefined ? { symbol: code } : { symbol: code, venue: nextVenue };
  if (sameCell(grid.cells[index], cell)) return grid;
  const cells = Array.from({ length: Math.max(grid.cells.length, index + 1) }, (_, at): TapeCell => (at === index ? cell : (grid.cells[at] ?? null)));
  return { ...grid, cells: trimmed(cells) };
}

export function clearCell(grid: TapeGrid, index: number): TapeGrid {
  if (!grid.cells[index]) return grid;
  return { ...grid, cells: trimmed(grid.cells.map((cell, at) => (at === index ? null : cell))) };
}

export function setCellVenue(grid: TapeGrid, index: number, venue: Venue | null): TapeGrid {
  const cell = grid.cells[index];
  if (!cell) return grid;
  return putSymbol(grid, index, cell.symbol, venue);
}

export function resizeGrid(grid: TapeGrid, cols: number, rows: number): TapeGrid {
  const nextCols = Math.min(MAX_TAPE_COLS, Math.max(1, Math.trunc(cols)));
  const nextRows = Math.min(MAX_TAPE_ROWS, Math.max(1, Math.trunc(rows)));
  if (nextCols === grid.cols && nextRows === grid.rows) return grid;
  return { ...grid, cols: nextCols, rows: nextRows };
}

export function clearGrid(grid: TapeGrid): TapeGrid {
  return grid.cells.length === 0 ? grid : { ...grid, cells: [] };
}

export function shownSymbols(grid: TapeGrid): SymbolCode[] {
  return grid.cells.slice(0, visibleCount(grid)).flatMap((cell) => (cell === null ? [] : [cell.symbol]));
}

export function hiddenSymbolCount(grid: TapeGrid): number {
  return grid.cells.slice(visibleCount(grid)).filter((cell) => cell !== null).length;
}

export function revealHidden(grid: TapeGrid): TapeGrid {
  const needed = trimmed(grid.cells).length;
  if (needed <= visibleCount(grid)) return grid;
  const { cols, rows } = dimensionsFitting(needed, grid.cols);
  return { ...grid, cols, rows };
}

function defaultTapeMatrixConfig(): TapeMatrixConfig {
  return { grid: DEFAULT_TAPE_GRID, show: DEFAULT_TAPE_MATRIX_SHOW };
}

export function resolveTapeMatrixConfig(fields: TapeMatrixFields | undefined): TapeMatrixConfig {
  if (!fields) return defaultTapeMatrixConfig();
  return {
    grid: fields.grid ?? DEFAULT_TAPE_GRID,
    show: fields.show !== undefined ? normalizeTapeMatrixShow(fields.show) : DEFAULT_TAPE_MATRIX_SHOW,
  };
}

export function isTapeMatrixDraftFields(w: Record<string, unknown>): boolean {
  if (!absent(w.grid) && !isTapeGrid(w.grid)) return false;
  if (!absent(w.symbols)) {
    if (!Array.isArray(w.symbols) || w.symbols.length > MAX_LEGACY_SYMBOLS) return false;
    const seen = new Set<string>();
    for (const item of w.symbols) {
      if (typeof item !== "string" || !isStockCode(item) || seen.has(item)) return false;
      seen.add(item);
    }
  }
  if (!absent(w.cols) && !isLegacyCols(w.cols)) return false;
  if (!absent(w.depth) && !isLegacyDepth(w.depth)) return false;
  if (!absent(w.show) && !isStoredTapeMatrixShow(w.show)) return false;
  return true;
}

export function hasStoredTapeMatrixFields(fields: TapeMatrixFields | undefined): boolean {
  if (!fields) return false;
  return (
    fields.grid !== undefined ||
    fields.symbols !== undefined ||
    fields.cols !== undefined ||
    fields.depth !== undefined ||
    fields.show !== undefined
  );
}

export function restoreTapeMatrixFields(raw: TapeMatrixFields): StoredTapeMatrixFields {
  const hasLegacyFields = raw.symbols !== undefined || raw.cols !== undefined || raw.depth !== undefined;
  const grid = sanitizeGrid(raw.grid) ?? (hasLegacyFields ? gridFromLegacy(raw.symbols, raw.cols) : undefined);
  const show = normalizeTapeMatrixShowOption(raw.show);
  return { ...(grid !== undefined ? { grid } : {}), ...(show !== undefined ? { show } : {}) };
}

export function patchTapeMatrixFields(
  current: StoredTapeMatrixFields,
  patch: TapeMatrixWindowPatch,
): StoredTapeMatrixFields & { changed: boolean } {
  const nextGrid = patch.grid !== undefined ? (sanitizeGrid(patch.grid) ?? current.grid) : current.grid;
  const nextShow = normalizeTapeMatrixShowOption(patch.show !== undefined ? patch.show : current.show);
  const changed = !sameTapeGrid(current.grid, nextGrid) || !sameShow(current.show, nextShow);
  return {
    changed,
    ...(nextGrid !== undefined ? { grid: nextGrid } : {}),
    ...(nextShow !== undefined ? { show: nextShow } : {}),
  };
}

function sameShow(a: TapeMatrixShow | undefined, b: TapeMatrixShow | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return SHOW_KEYS.every((key) => a[key] === b[key]);
}

export function addSymbolToTapeMatrixFields(
  current: StoredTapeMatrixFields,
  code: SymbolCode,
  venue?: Venue,
): { readonly result: TapeMatrixAddResult; readonly grid?: TapeGrid } {
  const normalized = code.trim().toUpperCase();
  if (!isStockCode(normalized)) return { result: "invalid" };
  const grid = current.grid ?? DEFAULT_TAPE_GRID;
  const index = firstEmptyCell(grid);
  if (index === null) return { result: "full" };
  return { result: "added", grid: putSymbol(grid, index, normalized, venue) };
}

export const TAPE_INDEX_NOTICE = "지수는 호가 미니 그리드에 넣을 수 없습니다";

export function tapeMatrixAddNotice(result: TapeMatrixAddResult): string | null {
  if (result === "full") return "빈 칸이 없습니다. 바꿀 칸에 직접 놓으세요";
  if (result === "invalid") return TAPE_INDEX_NOTICE;
  return null;
}

export function readLegacyTapeMatrixConfig(id: WindowId): TapeMatrixFields | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    return {
      ...(Array.isArray(parsed.symbols) ? { symbols: cleanLegacySymbols(parsed.symbols) } : {}),
      ...(isLegacyCols(parsed.cols) ? { cols: parsed.cols } : {}),
      ...(isRecord(parsed.show) ? { show: normalizeTapeMatrixShow(parsed.show) } : {}),
    };
  } catch {
    return null;
  }
}

export function discardLegacyTapeMatrixConfig(id: WindowId): void {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${id}`);
  } catch {
    return;
  }
}
