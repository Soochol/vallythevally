import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SnapshotRow } from "./arrange";

const EMPTY_CODES: ReadonlySet<SymbolCode> = new Set();

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

function matchesSymbol(row: Pick<SnapshotRow, "code" | "name">, needle: string): boolean {
  return row.name.toLowerCase().includes(needle) || row.code.toLowerCase().includes(needle);
}

export function matchesSearchRow(themeName: string, row: Pick<SnapshotRow, "code" | "name">, needle: string): boolean {
  if (!needle) return true;
  return themeName.toLowerCase().includes(needle) || matchesSymbol(row, needle);
}

export function filterThemeRows(themeName: string, rows: readonly SnapshotRow[], query: string): SnapshotRow[] {
  const needle = normalizeSearchQuery(query);
  if (!needle || themeName.toLowerCase().includes(needle)) return [...rows];
  return rows.filter((row) => matchesSymbol(row, needle));
}

export function dimmedCodesForTheme(themeName: string, rows: readonly SnapshotRow[], query: string): ReadonlySet<SymbolCode> {
  const needle = normalizeSearchQuery(query);
  if (!needle || themeName.toLowerCase().includes(needle)) return EMPTY_CODES;
  const dimmed = new Set<SymbolCode>();
  for (const row of rows) {
    if (!matchesSymbol(row, needle)) dimmed.add(row.code);
  }
  return dimmed.size === 0 ? EMPTY_CODES : dimmed;
}
