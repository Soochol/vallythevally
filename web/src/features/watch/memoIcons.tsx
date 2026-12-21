import { createElement, useEffect, useSyncExternalStore } from "react";
import { migrateMemoIcon } from "../../lib/memoStyle";
import { createRecentListStore } from "../../persist/recentList";
import type { MemoSvgShape } from "./memoIconCatalog";

type MemoIconCatalogModule = typeof import("./memoIconCatalog");

export const MEMO_ICON_CATEGORY_NAMES = ["표시", "시장·돈", "업종", "자연·지역", "모양"] as const;

let loadedCatalog: MemoIconCatalogModule | null = null;
let catalogPromise: Promise<MemoIconCatalogModule> | null = null;
const catalogListeners = new Set<() => void>();

const recentIconStore = createRecentListStore<string>(
  "vv.recent-memo-icons.v1",
  32,
  (item) => (typeof item === "string" ? (migrateMemoIcon(item) ?? null) : null),
);

export const readRecentMemoIcons = recentIconStore.read;
export const rememberMemoIcon = recentIconStore.remember;
export const useRecentMemoIcons = recentIconStore.useRecent;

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
