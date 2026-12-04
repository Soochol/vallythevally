import { useEffect, useState } from "react";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { fetchLayout } from "../../api/userData";
import { windowId, type WindowIdentity } from "../../layout/kinds";
import { parsePlacement, type Placement } from "../../layout/placement";

export const LAYOUT_PREVIEW_DELAY_MS = 150;

export interface LayoutPreviewEntry {
  readonly updatedAt: number;
  readonly windows: readonly WindowIdentity[];
  readonly placement: Placement;
}

const previewCache = new Map<string, LayoutPreviewEntry>();

export function clearLayoutPreviewCache() {
  previewCache.clear();
}

function toPreviewEntry(updatedAt: number, layout: Layout): LayoutPreviewEntry {
  return {
    updatedAt,
    windows: layout.windows.map((window) => ({ id: windowId(window.id), kind: window.kind })),
    placement: parsePlacement(layout.placement),
  };
}

export function useHoveredLayoutPreview(options: {
  active: boolean;
  target: LayoutSummary | null;
  currentId: string;
  fetcher?: (id: string, signal?: AbortSignal) => Promise<Layout>;
}): LayoutPreviewEntry | null {
  const { active, target, currentId, fetcher = fetchLayout } = options;
  const targetId = active && target && target.id !== currentId ? target.id : null;
  const targetUpdatedAt = targetId !== null && target ? target.updatedAt : null;

  const cached = targetId !== null ? previewCache.get(targetId) : undefined;
  const freshCached = cached && cached.updatedAt === targetUpdatedAt ? cached : null;

  const [loaded, setLoaded] = useState<{ id: string; entry: LayoutPreviewEntry } | null>(null);

  useEffect(() => {
    if (targetId === null || targetUpdatedAt === null || freshCached !== null) return;
    let controller: AbortController | null = null;
    const timer = setTimeout(() => {
      controller = new AbortController();
      const { signal } = controller;
      void fetcher(targetId, signal).then(
        (layout) => {
          if (signal.aborted) return;
          const entry = toPreviewEntry(targetUpdatedAt, layout);
          previewCache.set(targetId, entry);
          setLoaded({ id: targetId, entry });
        },
        () => {},
      );
    }, LAYOUT_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller?.abort();
    };
  }, [targetId, targetUpdatedAt, freshCached, fetcher]);

  if (targetId === null || targetUpdatedAt === null) return null;
  if (freshCached) return freshCached;
  if (loaded && loaded.id === targetId && loaded.entry.updatedAt === targetUpdatedAt) return loaded.entry;
  return null;
}
