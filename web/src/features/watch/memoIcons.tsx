import { createElement, useEffect, useSyncExternalStore } from "react";
import { migrateMemoIcon } from "../../lib/memoStyle";
import type { MemoSvgShape } from "./memoIconCatalog";

type MemoIconCatalogModule = typeof import("./memoIconCatalog");

const RECENT_ICONS_KEY = "vv.recent-memo-icons.v1";
const MAX_RECENT_ICONS = 32;
const EMPTY_RECENT_ICONS: readonly string[] = [];

let loadedCatalog: MemoIconCatalogModule | null = null;
let catalogPromise: Promise<MemoIconCatalogModule> | null = null;
const catalogListeners = new Set<() => void>();

const recentIconListeners = new Set<() => void>();
let cachedRecentIconsRaw: string | null | undefined;
let cachedRecentIcons: readonly string[] = EMPTY_RECENT_ICONS;

export function getLoadedMemoIconCatalog(): MemoIconCatalogModule | null {
  return loadedCatalog;
}

export function loadMemoIconCatalog(): Promise<MemoIconCatalogModule> {
  if (loadedCatalog !== null) return Promise.resolve(loadedCatalog);
  if (catalogPromise === null) {
    catalogPromise = import("./memoIconCatalog").then(
      (mod) => {
        loadedCatalog = mod;
        for (const listener of catalogListeners) listener();
        return mod;
      },
      (err) => {
        catalogPromise = null;
        throw err;
      },
    );
  }
  return catalogPromise;
}

function subscribeCatalog(listener: () => void): () => void {
  catalogListeners.add(listener);
  return () => {
    catalogListeners.delete(listener);
  };
}

export function useMemoIconCatalog(enabled = true): MemoIconCatalogModule | null {
  const catalog = useSyncExternalStore(subscribeCatalog, getLoadedMemoIconCatalog, () => null);
  useEffect(() => {
    if (enabled && loadedCatalog === null) void loadMemoIconCatalog();
  }, [enabled]);
  return catalog;
}

export function memoIconLabel(icon: string): string | null {
  const normalized = migrateMemoIcon(icon);
  if (normalized === undefined) return null;
  return loadedCatalog?.MEMO_ICON_BY_NAME.get(normalized)?.label ?? null;
}

export function readRecentMemoIcons(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_ICONS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const normalized = migrateMemoIcon(item);
      if (normalized === undefined || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= MAX_RECENT_ICONS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function rememberMemoIcon(name: string): void {
  const normalized = migrateMemoIcon(name);
  if (normalized === undefined) return;
  try {
    const next = [normalized, ...readRecentMemoIcons().filter((item) => item !== normalized)].slice(0, MAX_RECENT_ICONS);
    localStorage.setItem(RECENT_ICONS_KEY, JSON.stringify(next));
  } catch {}
  cachedRecentIconsRaw = undefined;
  for (const listener of recentIconListeners) listener();
}

function recentIconsSnapshot(): readonly string[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(RECENT_ICONS_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRecentIconsRaw) return cachedRecentIcons;
  cachedRecentIconsRaw = raw;
  cachedRecentIcons = readRecentMemoIcons();
  return cachedRecentIcons;
}

function subscribeRecentIcons(listener: () => void): () => void {
  recentIconListeners.add(listener);
  return () => {
    recentIconListeners.delete(listener);
  };
}

export function useRecentMemoIcons(): readonly string[] {
  return useSyncExternalStore(subscribeRecentIcons, recentIconsSnapshot, () => EMPTY_RECENT_ICONS);
}

export function MemoIconSvg({ shapes, size = 14, color }: { readonly shapes: readonly MemoSvgShape[]; readonly size?: number; readonly color?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none"
      style={color === undefined ? undefined : { color }}
    >
      {shapes.map(([tag, attrs], index) => createElement(tag, { key: index, ...attrs }))}
    </svg>
  );
}

export function MemoIcon({ icon, size = 14, color }: { readonly icon: string | undefined; readonly size?: number; readonly color?: string }) {
  const normalized = migrateMemoIcon(icon);
  const catalog = useMemoIconCatalog(normalized !== undefined);
  if (normalized === undefined || catalog === null) return null;
  const entry = catalog.MEMO_ICON_BY_NAME.get(normalized);
  if (entry === undefined) return null;
  return <MemoIconSvg shapes={entry.shapes} size={size} color={color} />;
}
