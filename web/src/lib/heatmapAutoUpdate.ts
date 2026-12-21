import type { HeatmapTheme } from "../api/generated/HeatmapTheme";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { CatalogReasonSource } from "../api/generated/contract/CatalogReasonSource";
import type { CatalogSymbolReason } from "../api/generated/contract/CatalogSymbolReason";
import type { CatalogTheme } from "../api/generated/contract/CatalogTheme";
import type { CatalogThemeChange } from "../api/generated/contract/CatalogThemeChange";
import type { HeatmapCatalog } from "../api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogChanges } from "../api/generated/contract/HeatmapCatalogChanges";
import { MAX_THEME_SYMBOLS, MAX_THEMES, sameThemes } from "./heatmapThemes";
import { KST_OFFSET_SECONDS } from "./kst";
import { isIndexCode } from "./symbol";

export interface HeatmapAutoUpdatePref {
  readonly enabled: boolean;
  readonly appliedVersion: number;
  readonly lastPoppedVersion: number;
}

export const DEFAULT_HEATMAP_AUTO_UPDATE_PREF: HeatmapAutoUpdatePref = {
  enabled: false,
  appliedVersion: 0,
  lastPoppedVersion: 0,
};

export interface AutoUpdateGroupItem {
  readonly symbols: readonly SymbolCode[];
  readonly reason?: string;
  readonly source?: CatalogReasonSource;
}

export interface AutoUpdateThemeEntry {
  readonly theme: string;
  readonly fresh: boolean;
  readonly added: readonly AutoUpdateGroupItem[];
  readonly removed: readonly SymbolCode[];
  readonly removedTheme?: boolean;
}

export interface AutoUpdateSkippedEntry {
  readonly theme: string;
  readonly kind: "missing_mine" | "theme_limit" | "symbol_limit";
  readonly symbols?: readonly SymbolCode[];
}

export interface AutoUpdateSummary {
  readonly version: number;
  readonly updatedAtMs: number;
  readonly freshThemeCount: number;
  readonly addedSymbolCount: number;
  readonly removedSymbolCount: number;
  readonly removedThemeCount: number;
  readonly entries: readonly AutoUpdateThemeEntry[];
  readonly skipped: readonly AutoUpdateSkippedEntry[];
  readonly documentChanged: boolean;
  readonly alreadyReflected: boolean;
}

export interface AutoUpdateUndoPatch {
  readonly addedThemeIds: readonly string[];
  readonly addedSymbolsByTheme: readonly {
    readonly themeId: string;
    readonly themeName: string;
    readonly symbols: readonly SymbolCode[];
  }[];
  readonly removedSymbolsByTheme: readonly {
    readonly themeId: string;
    readonly themeName: string;
    readonly removed: readonly {
      readonly code: SymbolCode;
      readonly prevIndex: number;
    }[];
  }[];
  readonly removedThemes: readonly {
    readonly theme: HeatmapTheme;
    readonly prevIndex: number;
  }[];
}

export interface AutoUpdateApplyResult {
  readonly themes: HeatmapTheme[];
  readonly summary: AutoUpdateSummary;
  readonly patch: AutoUpdateUndoPatch;
}

export type AutoUpdateRedoSource =
  | { readonly kind: "initial"; readonly catalog: HeatmapCatalog; readonly reasons: readonly CatalogSymbolReason[] }
  | { readonly kind: "changes"; readonly changes: HeatmapCatalogChanges };

export interface AutoUpdateRecord {
  readonly summary: AutoUpdateSummary;
  readonly patch: AutoUpdateUndoPatch;
  readonly undone: boolean;
  readonly redoSource?: AutoUpdateRedoSource;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function parseHeatmapAutoUpdatePref(raw: unknown): HeatmapAutoUpdatePref {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_HEATMAP_AUTO_UPDATE_PREF;
  }
  const record = raw as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    appliedVersion: nonNegativeInt(record.appliedVersion),
    lastPoppedVersion: nonNegativeInt(record.lastPoppedVersion),
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatAutoUpdateDateTime(updatedAtMs: number): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return "";
  const kst = new Date(updatedAtMs + KST_OFFSET_SECONDS * 1000);
  return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 ${pad2(kst.getUTCHours())}:${pad2(kst.getUTCMinutes())}`;
}

export function isSafeHttpsUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeCatalogReasons(reasons: readonly CatalogSymbolReason[]): CatalogSymbolReason[] {
  return reasons.map((item) => {
    const source = item.source && item.source.name.trim() && isSafeHttpsUrl(item.source.url)
      ? { name: item.source.name.trim(), url: item.source.url.trim() }
      : undefined;
    return {
      theme: item.theme,
      symbol: item.symbol,
      reason: item.reason,
      ...(source !== undefined ? { source } : {}),
    };
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseArray<T>(value: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const item of value) {
    const parsed = parseItem(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseStringArray(value: unknown): string[] | null {
  return parseArray(value, (item) => (typeof item === "string" ? item : null));
}

function parseReasonSource(value: unknown): CatalogReasonSource | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.name !== "string" || typeof value.url !== "string") return null;
  if (!isSafeHttpsUrl(value.url)) return null;
  return { name: value.name, url: value.url };
}

function parseAutoUpdateGroupItem(value: unknown): AutoUpdateGroupItem | null {
  if (!isPlainObject(value)) return null;
  const symbols = parseStringArray(value.symbols);
  if (symbols === null) return null;
  if (value.reason !== undefined && typeof value.reason !== "string") return null;
  let source: CatalogReasonSource | undefined;
  if (value.source !== undefined) {
    const parsed = parseReasonSource(value.source);
    if (parsed === null) return null;
    source = parsed;
  }
  return {
    symbols,
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
    ...(source !== undefined ? { source } : {}),
  };
}

function parseAutoUpdateThemeEntry(value: unknown): AutoUpdateThemeEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.theme !== "string" || typeof value.fresh !== "boolean") return null;
  if (value.removedTheme !== undefined && typeof value.removedTheme !== "boolean") return null;
  const added = parseArray(value.added, parseAutoUpdateGroupItem);
  const removed = parseStringArray(value.removed);
  if (added === null || removed === null) return null;
  return {
    theme: value.theme,
    fresh: value.fresh,
    added,
    removed,
    ...(value.removedTheme !== undefined ? { removedTheme: value.removedTheme } : {}),
  };
}

function parseAutoUpdateSkippedEntry(value: unknown): AutoUpdateSkippedEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.theme !== "string") return null;
  if (value.kind !== "missing_mine" && value.kind !== "theme_limit" && value.kind !== "symbol_limit") {
    return null;
  }
  let symbols: string[] | undefined;
  if (value.symbols !== undefined) {
    const parsed = parseStringArray(value.symbols);
    if (parsed === null) return null;
    symbols = parsed;
  }
  return {
    theme: value.theme,
    kind: value.kind,
    ...(symbols !== undefined ? { symbols } : {}),
  };
}

function parseAutoUpdateSummary(value: unknown): AutoUpdateSummary | null {
  if (!isPlainObject(value)) return null;
  if (
    !isNonNegativeInt(value.version)
    || !isFiniteNonNegativeNumber(value.updatedAtMs)
    || !isNonNegativeInt(value.freshThemeCount)
    || !isNonNegativeInt(value.addedSymbolCount)
    || !isNonNegativeInt(value.removedSymbolCount)
    || !isNonNegativeInt(value.removedThemeCount)
    || typeof value.documentChanged !== "boolean"
    || typeof value.alreadyReflected !== "boolean"
  ) {
    return null;
  }
  const entries = parseArray(value.entries, parseAutoUpdateThemeEntry);
  const skipped = parseArray(value.skipped, parseAutoUpdateSkippedEntry);
  if (entries === null || skipped === null) return null;
  return {
    version: value.version,
    updatedAtMs: value.updatedAtMs,
    freshThemeCount: value.freshThemeCount,
    addedSymbolCount: value.addedSymbolCount,
    removedSymbolCount: value.removedSymbolCount,
    removedThemeCount: value.removedThemeCount,
    entries,
    skipped,
    documentChanged: value.documentChanged,
    alreadyReflected: value.alreadyReflected,
  };
}

function parseThemeShape(value: unknown): CatalogTheme | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== "string" || typeof value.name !== "string") return null;
  const symbols = parseStringArray(value.symbols);
  if (symbols === null) return null;
  return { id: value.id, name: value.name, symbols };
}

function parseAutoUpdateUndoPatch(value: unknown): AutoUpdateUndoPatch | null {
  if (!isPlainObject(value)) return null;
  const addedThemeIds = parseStringArray(value.addedThemeIds);
  const addedSymbolsByTheme = parseArray(value.addedSymbolsByTheme, (item) => {
    if (!isPlainObject(item)) return null;
    if (typeof item.themeId !== "string" || typeof item.themeName !== "string") return null;
    const symbols = parseStringArray(item.symbols);
    if (symbols === null) return null;
    return { themeId: item.themeId, themeName: item.themeName, symbols };
  });
  const removedSymbolsByTheme = parseArray(value.removedSymbolsByTheme, (item) => {
    if (!isPlainObject(item)) return null;
    if (typeof item.themeId !== "string" || typeof item.themeName !== "string") return null;
    const removed = parseArray(item.removed, (entry) => {
      if (!isPlainObject(entry)) return null;
      if (typeof entry.code !== "string" || !isNonNegativeInt(entry.prevIndex)) return null;
      return { code: entry.code, prevIndex: entry.prevIndex };
    });
    if (removed === null) return null;
    return { themeId: item.themeId, themeName: item.themeName, removed };
  });
  const removedThemes = parseArray(value.removedThemes, (item) => {
    if (!isPlainObject(item)) return null;
    const theme = parseThemeShape(item.theme);
    if (theme === null || !isNonNegativeInt(item.prevIndex)) return null;
    return { theme, prevIndex: item.prevIndex };
  });
  if (
    addedThemeIds === null
    || addedSymbolsByTheme === null
    || removedSymbolsByTheme === null
    || removedThemes === null
  ) {
    return null;
  }
  return {
    addedThemeIds,
    addedSymbolsByTheme,
    removedSymbolsByTheme,
    removedThemes,
  };
}

function parseCatalogSymbolReason(value: unknown): CatalogSymbolReason | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.theme !== "string" || typeof value.symbol !== "string" || typeof value.reason !== "string") {
    return null;
  }
  let source: CatalogReasonSource | undefined;
  if (value.source !== undefined) {
    const parsed = parseReasonSource(value.source);
    if (parsed === null) return null;
    source = parsed;
  }
  return {
    theme: value.theme,
    symbol: value.symbol,
    reason: value.reason,
    ...(source !== undefined ? { source } : {}),
  };
}

function parseCatalogThemeChange(value: unknown): CatalogThemeChange | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.name !== "string") return null;
  const added = parseStringArray(value.added);
  const removed = parseStringArray(value.removed);
  if (added === null || removed === null) return null;
  return { name: value.name, added, removed };
}

function parseHeatmapCatalog(value: unknown): HeatmapCatalog | null {
  if (!isPlainObject(value)) return null;
  if (!isNonNegativeInt(value.version) || !isFiniteNumber(value.updatedAtMs)) return null;
  const themes = parseArray(value.themes, parseThemeShape);
  if (themes === null) return null;
  return { version: value.version, updatedAtMs: value.updatedAtMs, themes };
}

function parseHeatmapCatalogChanges(value: unknown): HeatmapCatalogChanges | null {
  if (!isPlainObject(value)) return null;
  if (
    !isNonNegativeInt(value.since)
    || !isNonNegativeInt(value.version)
    || !isFiniteNumber(value.updatedAtMs)
  ) {
    return null;
  }
  const addedThemes = parseArray(value.addedThemes, parseThemeShape);
  const removedThemes = parseArray(value.removedThemes, parseThemeShape);
  const changedThemes = parseArray(value.changedThemes, parseCatalogThemeChange);
  const reasons = parseArray(value.reasons, parseCatalogSymbolReason);
  if (
    addedThemes === null
    || removedThemes === null
    || changedThemes === null
    || reasons === null
  ) {
    return null;
  }
  return {
    since: value.since,
    version: value.version,
    updatedAtMs: value.updatedAtMs,
    addedThemes,
    removedThemes,
    changedThemes,
    reasons,
  };
}

function parseRedoSource(value: unknown): AutoUpdateRedoSource | null {
  if (!isPlainObject(value)) return null;
  if (value.kind === "initial") {
    const catalog = parseHeatmapCatalog(value.catalog);
    const reasons = parseArray(value.reasons, parseCatalogSymbolReason);
    if (catalog === null || reasons === null) return null;
    return { kind: "initial", catalog, reasons };
  }
  if (value.kind === "changes") {
    const changes = parseHeatmapCatalogChanges(value.changes);
    if (changes === null) return null;
    return { kind: "changes", changes };
  }
  return null;
}

export function parseStoredAutoUpdateRecord(raw: unknown): AutoUpdateRecord | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.undone !== "boolean") return null;
  const summary = parseAutoUpdateSummary(raw.summary);
  const patch = parseAutoUpdateUndoPatch(raw.patch);
  if (summary === null || patch === null) return null;
  let redoSource: AutoUpdateRedoSource | undefined;
  if (raw.redoSource !== undefined) {
    const parsed = parseRedoSource(raw.redoSource);
    if (parsed === null) return null;
    redoSource = parsed;
  }
  return {
    summary,
    patch,
    undone: raw.undone,
    ...(redoSource !== undefined ? { redoSource } : {}),
  };
}

function cleanStockSymbols(symbols: readonly SymbolCode[]): SymbolCode[] {
  const seen = new Set<SymbolCode>();
  const out: SymbolCode[] = [];
  for (const code of symbols) {
    if (seen.has(code) || isIndexCode(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function buildReasonIndex(reasons: readonly CatalogSymbolReason[]): Map<string, CatalogSymbolReason> {
  const index = new Map<string, CatalogSymbolReason>();
  for (const item of reasons) {
    index.set(`${item.theme}\0${item.symbol}`, item);
  }
  return index;
}

function groupAddedSymbols(
  themeName: string,
  symbols: readonly SymbolCode[],
  reasonIndex: ReadonlyMap<string, CatalogSymbolReason>,
): AutoUpdateGroupItem[] {
  if (symbols.length === 0) return [];
  const groups = new Map<string, { symbols: SymbolCode[]; reason?: string; source?: CatalogReasonSource }>();
  const seen = new Set<SymbolCode>();
  for (const code of symbols) {
    if (seen.has(code)) continue;
    seen.add(code);
    const entry = reasonIndex.get(`${themeName}\0${code}`);
    const reasonText = entry?.reason.trim() || undefined;
    const rawSource = entry?.source;
    const source = rawSource && rawSource.name.trim() && isSafeHttpsUrl(rawSource.url)
      ? { name: rawSource.name.trim(), url: rawSource.url.trim() }
      : undefined;
    const key = `${reasonText ?? ""}\0${source?.name ?? ""}\0${source?.url ?? ""}`;
    const existing = groups.get(key);
    if (existing) {
      existing.symbols.push(code);
    } else {
      groups.set(key, {
        symbols: [code],
        ...(reasonText !== undefined ? { reason: reasonText } : {}),
        ...(source !== undefined ? { source } : {}),
      });
    }
  }
  return [...groups.values()];
}

function sameSymbolSet(a: readonly SymbolCode[], b: readonly SymbolCode[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const code of setA) {
    if (!setB.has(code)) return false;
  }
  return true;
}

function countSummary(entries: readonly AutoUpdateThemeEntry[]) {
  let freshThemeCount = 0;
  let addedSymbolCount = 0;
  let removedSymbolCount = 0;
  let removedThemeCount = 0;
  for (const entry of entries) {
    if (entry.fresh) freshThemeCount += 1;
    for (const group of entry.added) addedSymbolCount += group.symbols.length;
    if (entry.removedTheme) removedThemeCount += 1;
    else removedSymbolCount += entry.removed.length;
  }
  return { freshThemeCount, addedSymbolCount, removedSymbolCount, removedThemeCount };
}

function appendSymbolsWithCap(
  existing: readonly SymbolCode[],
  incoming: readonly SymbolCode[],
): { readonly allowed: SymbolCode[]; readonly overflow: SymbolCode[] } {
  const held = new Set(existing);
  const missing = incoming.filter((code) => !held.has(code));
  const room = Math.max(0, MAX_THEME_SYMBOLS - existing.length);
  return {
    allowed: missing.slice(0, room),
    overflow: missing.slice(room),
  };
}

export function applyInitialAutoUpdate(
  mine: readonly HeatmapTheme[],
  catalog: HeatmapCatalog,
  reasons: readonly CatalogSymbolReason[],
  newId: (catalogId: string) => string,
): AutoUpdateApplyResult {
  const result = applyCatalogChanges(
    mine,
    {
      since: 0,
      version: catalog.version,
      updatedAtMs: catalog.updatedAtMs,
      addedThemes: catalog.themes,
      removedThemes: [],
      changedThemes: [],
      reasons: [...reasons],
    },
    newId,
  );
  if (!result.summary.alreadyReflected) return result;
  return {
    ...result,
    summary: {
      ...result.summary,
      freshThemeCount: 0,
      addedSymbolCount: 0,
      removedSymbolCount: 0,
      removedThemeCount: 0,
      entries: [],
      alreadyReflected: false,
    },
  };
}

export function previewInitialAutoUpdate(
  mine: readonly HeatmapTheme[],
  catalog: HeatmapCatalog,
  reasons: readonly CatalogSymbolReason[] = [],
): AutoUpdateSummary {
  return applyInitialAutoUpdate(mine, catalog, reasons, (catalogId) => catalogId).summary;
}

function isAlreadyReflected(mine: readonly HeatmapTheme[], changes: HeatmapCatalogChanges): boolean {
  const byName = new Map(mine.map((theme) => [theme.name, new Set(theme.symbols)] as const));
  for (const added of changes.addedThemes) {
    const symbols = byName.get(added.name);
    if (!symbols) return false;
    for (const code of cleanStockSymbols(added.symbols)) {
      if (!symbols.has(code)) return false;
    }
  }
  for (const change of changes.changedThemes) {
    const symbols = byName.get(change.name);
    if (!symbols) return false;
    for (const code of cleanStockSymbols(change.added)) {
      if (!symbols.has(code)) return false;
    }
    for (const code of change.removed) {
      if (symbols.has(code)) return false;
    }
  }
  for (const removed of changes.removedThemes) {
    if (byName.has(removed.name)) return false;
  }
  return true;
}

function summaryEntriesFromChanges(
  changes: HeatmapCatalogChanges,
  reasonIndex: ReadonlyMap<string, CatalogSymbolReason>,
): AutoUpdateThemeEntry[] {
  const entries: AutoUpdateThemeEntry[] = [];
  for (const added of changes.addedThemes) {
    entries.push({
      theme: added.name,
      fresh: true,
      added: groupAddedSymbols(added.name, cleanStockSymbols(added.symbols), reasonIndex),
      removed: [],
    });
  }
  for (const change of changes.changedThemes) {
    const cleanedAdded = cleanStockSymbols(change.added);
    if (cleanedAdded.length === 0 && change.removed.length === 0) continue;
    entries.push({
      theme: change.name,
      fresh: false,
      added: groupAddedSymbols(change.name, cleanedAdded, reasonIndex),
      removed: [...change.removed],
    });
  }
  for (const removed of changes.removedThemes) {
    entries.push({
      theme: removed.name,
      fresh: false,
      added: [],
      removed: cleanStockSymbols(removed.symbols),
      removedTheme: true,
    });
  }
  return entries;
}

export function applyCatalogChanges(
  mine: readonly HeatmapTheme[],
  changes: HeatmapCatalogChanges,
  newId: (catalogId: string) => string,
): AutoUpdateApplyResult {
  const next = mine.map((theme) => ({ ...theme, symbols: [...theme.symbols] }));
  const reasonIndex = buildReasonIndex(changes.reasons);
  const entries: AutoUpdateThemeEntry[] = [];
  const skipped: AutoUpdateSkippedEntry[] = [];
  const addedThemeIds: string[] = [];
  const addedSymbolsByTheme: { themeId: string; themeName: string; symbols: SymbolCode[] }[] = [];
  const removedSymbolsByTheme: {
    themeId: string;
    themeName: string;
    removed: { code: SymbolCode; prevIndex: number }[];
  }[] = [];
  const removedThemes: { theme: HeatmapTheme; prevIndex: number }[] = [];

  for (const change of changes.changedThemes) {
    const idx = next.findIndex((theme) => theme.name === change.name);
    if (idx < 0) {
      if (cleanStockSymbols(change.added).length > 0) {
        skipped.push({ theme: change.name, kind: "missing_mine" });
      }
      continue;
    }
    const target = next[idx]!;
    const removeSet = new Set(change.removed);
    const removedHere: { code: SymbolCode; prevIndex: number }[] = [];
    const keptSymbols: SymbolCode[] = [];
    for (let i = 0; i < target.symbols.length; i += 1) {
      const code = target.symbols[i]!;
      if (removeSet.has(code)) removedHere.push({ code, prevIndex: i });
      else keptSymbols.push(code);
    }
    const { allowed, overflow } = appendSymbolsWithCap(keptSymbols, cleanStockSymbols(change.added));

    next[idx] = { ...target, symbols: [...keptSymbols, ...allowed] };
    if (removedHere.length > 0) {
      removedSymbolsByTheme.push({ themeId: target.id, themeName: target.name, removed: removedHere });
    }
    if (allowed.length > 0) {
      addedSymbolsByTheme.push({ themeId: target.id, themeName: target.name, symbols: allowed });
    }
    if (allowed.length > 0 || removedHere.length > 0) {
      entries.push({
        theme: target.name,
        fresh: false,
        added: groupAddedSymbols(target.name, allowed, reasonIndex),
        removed: removedHere.map((item) => item.code),
      });
    }
    if (overflow.length > 0) {
      skipped.push({ theme: target.name, kind: "symbol_limit", symbols: overflow });
    }
  }

  const removeThemeIndices = new Set<number>();
  for (const removed of changes.removedThemes) {
    const idx = next.findIndex((theme, index) => !removeThemeIndices.has(index) && theme.name === removed.name);
    if (idx < 0) continue;
    const candidate = next[idx]!;
    if (!sameSymbolSet(candidate.symbols, cleanStockSymbols(removed.symbols))) continue;
    removeThemeIndices.add(idx);
    removedThemes.push({ theme: { ...candidate, symbols: [...candidate.symbols] }, prevIndex: idx });
    entries.push({
      theme: candidate.name,
      fresh: false,
      added: [],
      removed: [...candidate.symbols],
      removedTheme: true,
    });
  }
  if (removeThemeIndices.size > 0) {
    const remaining = next.filter((_, index) => !removeThemeIndices.has(index));
    next.splice(0, next.length, ...remaining);
  }

  for (const added of changes.addedThemes) {
    const cleaned = cleanStockSymbols(added.symbols);
    const existingIndex = next.findIndex((theme) => theme.name === added.name);
    if (existingIndex >= 0) {
      const existing = next[existingIndex]!;
      const { allowed, overflow } = appendSymbolsWithCap(existing.symbols, cleaned);
      if (allowed.length > 0) {
        next[existingIndex] = { ...existing, symbols: [...existing.symbols, ...allowed] };
        addedSymbolsByTheme.push({ themeId: existing.id, themeName: existing.name, symbols: allowed });
        entries.push({
          theme: existing.name,
          fresh: false,
          added: groupAddedSymbols(existing.name, allowed, reasonIndex),
          removed: [],
        });
      }
      if (overflow.length > 0) {
        skipped.push({ theme: existing.name, kind: "symbol_limit", symbols: overflow });
      }
      continue;
    }

    if (next.length >= MAX_THEMES) {
      skipped.push({ theme: added.name, kind: "theme_limit" });
      continue;
    }

    const { allowed, overflow } = appendSymbolsWithCap([], cleaned);
    const id = newId(added.id);
    next.push({ id, name: added.name, symbols: allowed });
    addedThemeIds.push(id);
    entries.push({
      theme: added.name,
      fresh: true,
      added: groupAddedSymbols(added.name, allowed, reasonIndex),
      removed: [],
    });
    if (overflow.length > 0) {
      skipped.push({ theme: added.name, kind: "symbol_limit", symbols: overflow });
    }
  }

  const documentChanged = !sameThemes(mine, next);
  const hasServerDelta =
    changes.addedThemes.length > 0 || changes.changedThemes.length > 0 || changes.removedThemes.length > 0;
  const alreadyReflected = !documentChanged && hasServerDelta && skipped.length === 0 && isAlreadyReflected(mine, changes);
  const finalEntries = alreadyReflected ? summaryEntriesFromChanges(changes, reasonIndex) : entries;
  const counts = countSummary(finalEntries);

  return {
    themes: next,
    summary: {
      version: changes.version,
      updatedAtMs: changes.updatedAtMs,
      ...counts,
      entries: finalEntries,
      skipped,
      documentChanged,
      alreadyReflected,
    },
    patch: {
      addedThemeIds,
      addedSymbolsByTheme,
      removedSymbolsByTheme,
      removedThemes,
    },
  };
}

export function revertAutoUpdatePatch(
  current: readonly HeatmapTheme[],
  patch: AutoUpdateUndoPatch,
): HeatmapTheme[] {
  const addedThemeIdSet = new Set(patch.addedThemeIds);
  const next = current
    .filter((theme) => !addedThemeIdSet.has(theme.id))
    .map((theme) => ({ ...theme, symbols: [...theme.symbols] }));

  const findThemeIndex = (themeId: string, themeName: string) => {
    const byId = next.findIndex((theme) => theme.id === themeId);
    return byId >= 0 ? byId : next.findIndex((theme) => theme.name === themeName);
  };

  for (const item of patch.addedSymbolsByTheme) {
    const idx = findThemeIndex(item.themeId, item.themeName);
    if (idx < 0) continue;
    const target = next[idx]!;
    const removeSet = new Set(item.symbols);
    next[idx] = { ...target, symbols: target.symbols.filter((code) => !removeSet.has(code)) };
  }

  for (const item of patch.removedSymbolsByTheme) {
    const idx = findThemeIndex(item.themeId, item.themeName);
    if (idx < 0) continue;
    const target = next[idx]!;
    const symbols = [...target.symbols];
    const sorted = [...item.removed].sort((a, b) => a.prevIndex - b.prevIndex);
    for (const removed of sorted) {
      if (symbols.includes(removed.code) || symbols.length >= MAX_THEME_SYMBOLS) continue;
      const insertAt = Math.min(Math.max(0, removed.prevIndex), symbols.length);
      symbols.splice(insertAt, 0, removed.code);
    }
    next[idx] = { ...target, symbols };
  }

  const sortedThemes = [...patch.removedThemes].sort((a, b) => a.prevIndex - b.prevIndex);
  for (const item of sortedThemes) {
    if (next.length >= MAX_THEMES) break;
    if (next.some((theme) => theme.id === item.theme.id || theme.name === item.theme.name)) continue;
    const insertAt = Math.min(Math.max(0, item.prevIndex), next.length);
    next.splice(insertAt, 0, { ...item.theme, symbols: [...item.theme.symbols] });
  }

  return next;
}

export function collectSummarySymbolCodes(summary: AutoUpdateSummary): SymbolCode[] {
  const codes = new Set<SymbolCode>();
  for (const entry of summary.entries) {
    for (const group of entry.added) {
      for (const code of group.symbols) codes.add(code);
    }
    for (const code of entry.removed) codes.add(code);
  }
  for (const skip of summary.skipped) {
    for (const code of skip.symbols ?? []) codes.add(code);
  }
  return [...codes];
}
