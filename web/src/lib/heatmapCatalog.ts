import type { HeatmapTheme } from "../api/generated/HeatmapTheme";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { CatalogTheme } from "../api/generated/contract/CatalogTheme";
import type { HeatmapCatalog } from "../api/generated/contract/HeatmapCatalog";
import { MAX_THEME_SYMBOLS, MAX_THEMES } from "./heatmapThemes";
import { KST_OFFSET_SECONDS } from "./kst";
import { isIndexCode } from "./symbol";

export type CatalogImportMode = "add-new" | "update-same" | "replace";

export interface CatalogImportReport {
  readonly mode: CatalogImportMode;
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly skipped: readonly string[];
  readonly overThemeLimit: readonly string[];
}

export interface CatalogImportResult {
  readonly themes: HeatmapTheme[];
  readonly report: CatalogImportReport;
  readonly addedIds: readonly string[];
  readonly updatedIds: readonly string[];
}

export interface CatalogThemeDiff {
  readonly name: string;
  readonly plus: readonly SymbolCode[];
  readonly minus: readonly SymbolCode[];
  readonly moved: boolean;
}

export interface CatalogDiff {
  readonly added: readonly CatalogTheme[];
  readonly removed: readonly CatalogTheme[];
  readonly changed: readonly CatalogThemeDiff[];
}

const PREVIEW_NAME_LIMIT = 4;

function cleanSymbols(symbols: readonly SymbolCode[]): SymbolCode[] {
  return [...new Set(symbols)].filter((code) => !isIndexCode(code)).slice(0, MAX_THEME_SYMBOLS);
}

function summarizeNames(names: readonly string[]): string {
  const head = names.slice(0, PREVIEW_NAME_LIMIT).join(", ");
  return names.length > PREVIEW_NAME_LIMIT ? `${head} 외 ${names.length - PREVIEW_NAME_LIMIT}개` : head;
}

export function isCatalogAvailable(catalog: HeatmapCatalog | undefined): catalog is HeatmapCatalog {
  return catalog !== undefined && catalog.version > 0 && catalog.themes.length > 0;
}

export function catalogSymbolCount(themes: readonly { readonly symbols: readonly SymbolCode[] }[]): number {
  let total = 0;
  for (const theme of themes) total += theme.symbols.length;
  return total;
}

export function formatCatalogUpdatedDate(updatedAtMs: number): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return "";
  const kst = new Date(updatedAtMs + KST_OFFSET_SECONDS * 1000);
  return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일`;
}

export function importCatalogThemes(
  mine: readonly HeatmapTheme[],
  catalog: readonly CatalogTheme[],
  pickedIds: ReadonlySet<string>,
  mode: CatalogImportMode,
  newId: (catalogId: string) => string,
): CatalogImportResult {
  const picked = catalog.filter((theme) => pickedIds.has(theme.id));
  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const overThemeLimit: string[] = [];
  const addedIds: string[] = [];
  const updatedIds: string[] = [];

  if (picked.length === 0) {
    return {
      themes: mine.map((theme) => ({ ...theme, symbols: [...theme.symbols] })),
      report: { mode, added, updated, skipped, overThemeLimit },
      addedIds,
      updatedIds,
    };
  }

  if (mode === "replace") {
    const next: HeatmapTheme[] = [];
    const seenNames = new Set<string>();
    for (const theme of picked) {
      if (seenNames.has(theme.name)) continue;
      if (next.length >= MAX_THEMES) {
        overThemeLimit.push(theme.name);
        continue;
      }
      const id = newId(theme.id);
      next.push({ id, name: theme.name, symbols: cleanSymbols(theme.symbols) });
      seenNames.add(theme.name);
      added.push(theme.name);
      addedIds.push(id);
    }
    return {
      themes: next,
      report: { mode, added, updated, skipped, overThemeLimit },
      addedIds,
      updatedIds,
    };
  }

  const next = mine.map((theme) => ({ ...theme, symbols: [...theme.symbols] }));
  for (const theme of picked) {
    const existingIndex = next.findIndex((candidate) => candidate.name === theme.name);
    if (existingIndex >= 0) {
      if (mode === "update-same") {
        const existing = next[existingIndex]!;
        next[existingIndex] = { ...existing, symbols: cleanSymbols(theme.symbols) };
        updated.push(theme.name);
        updatedIds.push(existing.id);
      } else {
        skipped.push(theme.name);
      }
      continue;
    }
    if (next.length >= MAX_THEMES) {
      overThemeLimit.push(theme.name);
      continue;
    }
    const id = newId(theme.id);
    next.push({ id, name: theme.name, symbols: cleanSymbols(theme.symbols) });
    added.push(theme.name);
    addedIds.push(id);
  }
  return {
    themes: next,
    report: { mode, added, updated, skipped, overThemeLimit },
    addedIds,
    updatedIds,
  };
}

export function previewCatalogImport(
  mine: readonly HeatmapTheme[],
  catalog: readonly CatalogTheme[],
  pickedIds: ReadonlySet<string>,
  mode: CatalogImportMode,
): CatalogImportReport {
  const picked = catalog.filter((theme) => pickedIds.has(theme.id));
  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const overThemeLimit: string[] = [];
  if (picked.length === 0) return { mode, added, updated, skipped, overThemeLimit };
  if (mode === "replace") {
    const seenNames = new Set<string>();
    for (const theme of picked) {
      if (seenNames.has(theme.name)) continue;
      if (seenNames.size >= MAX_THEMES) overThemeLimit.push(theme.name);
      else {
        seenNames.add(theme.name);
        added.push(theme.name);
      }
    }
    return { mode, added, updated, skipped, overThemeLimit };
  }
  const existingNames = new Set(mine.map((theme) => theme.name));
  let total = mine.length;
  for (const theme of picked) {
    if (existingNames.has(theme.name)) {
      if (mode === "update-same") updated.push(theme.name);
      else skipped.push(theme.name);
      continue;
    }
    if (total >= MAX_THEMES) {
      overThemeLimit.push(theme.name);
      continue;
    }
    existingNames.add(theme.name);
    total += 1;
    added.push(theme.name);
  }
  return { mode, added, updated, skipped, overThemeLimit };
}

export function importCatalogNotices(report: CatalogImportReport): string[] {
  const notices: string[] = [];
  if (report.mode === "replace") {
    if (report.added.length === 0) return ["가져올 추천 테마를 선택해 주세요."];
    notices.push(`내 테마를 추천 테마 ${report.added.length}개로 바꿨습니다.`);
  } else if (report.added.length === 0 && report.updated.length === 0) {
    notices.push("가져올 새 추천 테마가 없습니다.");
  } else if (report.added.length === 0) {
    notices.push(`추천 테마 ${report.updated.length}개를 갱신했습니다.`);
  } else {
    const suffix = report.updated.length > 0 ? ` · ${report.updated.length}개 갱신` : "";
    notices.push(`추천 테마 ${report.added.length}개를 가져왔습니다${suffix}.`);
  }
  if (report.skipped.length > 0) {
    notices.push(`이름이 같은 테마가 있어 건너뜀: ${summarizeNames(report.skipped)}`);
  }
  if (report.overThemeLimit.length > 0) {
    notices.push(`테마가 ${MAX_THEMES}개를 넘어 건너뜀: ${summarizeNames(report.overThemeLimit)}`);
  }
  return notices;
}

export function catalogDiff(before: readonly CatalogTheme[], after: readonly CatalogTheme[]): CatalogDiff {
  const beforeByName = new Map(before.map((theme) => [theme.name, theme] as const));
  const afterByName = new Map(after.map((theme) => [theme.name, theme] as const));
  const added = after.filter((theme) => !beforeByName.has(theme.name));
  const removed = before.filter((theme) => !afterByName.has(theme.name));
  const changed: CatalogThemeDiff[] = [];
  for (const theme of after) {
    const prev = beforeByName.get(theme.name);
    if (!prev) continue;
    const prevSet = new Set(prev.symbols);
    const nextSet = new Set(theme.symbols);
    const plus = theme.symbols.filter((code) => !prevSet.has(code));
    const minus = prev.symbols.filter((code) => !nextSet.has(code));
    const moved = plus.length === 0 && minus.length === 0
      && (prev.symbols.length !== theme.symbols.length || prev.symbols.some((code, index) => code !== theme.symbols[index]));
    if (plus.length > 0 || minus.length > 0 || moved) {
      changed.push({ name: theme.name, plus, minus, moved });
    }
  }
  return { added, removed, changed };
}

export function isCatalogDiffEmpty(diff: CatalogDiff): boolean {
  return diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
}
