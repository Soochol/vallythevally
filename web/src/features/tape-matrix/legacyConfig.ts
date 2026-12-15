import type { SymbolCode } from "../../api/generated/SymbolCode";
import {
  type TapeMatrixShow,
  gridFromLegacy,
  resolveTapeMatrixConfig,
  type StoredTapeMatrixFields,
} from "../../layout/windows/tapeMatrixConfig";

export type GridCols = "auto" | "2" | "3" | "4";
export type TapeDepth = "fit" | "5" | "10";
export type TapeMatrixAddResult = "added" | "duplicate" | "invalid" | "limit";

export const MAX_TAPE_MATRIX_SYMBOLS = 12;

export interface TapeMatrixConfig {
  readonly cols: GridCols;
  readonly depth: TapeDepth;
  readonly show: TapeMatrixShow;
  readonly symbols: readonly SymbolCode[];
}

export function resolveLegacyConfig(fields: StoredTapeMatrixFields | undefined, cols: GridCols, depth: TapeDepth): TapeMatrixConfig {
  const { grid, show } = resolveTapeMatrixConfig(fields);
  const symbols: SymbolCode[] = [];
  for (const cell of grid.cells.slice(0, grid.cols * grid.rows)) {
    if (cell !== null && !symbols.includes(cell.symbol)) symbols.push(cell.symbol);
  }
  return { cols, depth, show, symbols };
}

export const symbolsPatch = (symbols: readonly SymbolCode[]) => ({ grid: gridFromLegacy(symbols, "auto") });

export function checkTapeMatrixAdd(symbols: readonly SymbolCode[], code: SymbolCode): TapeMatrixAddResult {
  if (symbols.includes(code)) return "duplicate";
  if (symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
  return "added";
}

export function tapeMatrixAddNotice(result: "duplicate" | "limit", code: SymbolCode, name?: string): string;
export function tapeMatrixAddNotice(result: TapeMatrixAddResult, code: SymbolCode, name?: string): string | null;
export function tapeMatrixAddNotice(result: TapeMatrixAddResult, code: SymbolCode, name?: string): string | null {
  if (result === "duplicate") return `${name ? `${name}(${code})` : code}는 이미 호가 미니 그리드에 있습니다`;
  if (result === "limit") return `최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`;
  return null;
}
