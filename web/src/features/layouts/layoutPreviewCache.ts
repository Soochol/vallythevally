import { useEffect, useState } from "react";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { fetchLayout } from "../../api/userData";
import { withReadRetry } from "../../api/retry";
import { windowId, type WindowIdentity } from "../../layout/kinds";
import { parsePlacement, type Placement } from "../../layout/placement";

export const LAYOUT_PREVIEW_DELAY_MS = 150;

export interface LayoutPreviewEntry {
  readonly updatedAt: number;
  readonly windows: readonly WindowIdentity[];
  readonly placement: Placement;
}

export type HoveredLayoutPreview =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly entry: LayoutPreviewEntry }
  | { readonly status: "error" };

type RequestOutcome = { readonly key: string; readonly status: "ready" | "error" };

const previewCache = new Map<string, LayoutPreviewEntry>();

export function clearLayoutPreviewCache() {
  previewCache.clear();
}

export function layoutArrangement(layout: Layout): Omit<LayoutPreviewEntry, "updatedAt"> {
  return {
    windows: layout.windows.map((window) => ({ id: windowId(window.id), kind: window.kind })),
    placement: parsePlacement(layout.placement),
  };
}

export function useHoveredLayoutPreview(options: {
  active: boolean;
  target: LayoutSummary | null;
  currentId: string;
  fetcher?: (id: string, signal?: AbortSignal) => Promise<Layout>;
}): HoveredLayoutPreview {
  const { active, target, currentId, fetcher = fetchLayout } = options;
  const targetId = active && target && target.id !== currentId ? target.id : null;
  const targetUpdatedAt = targetId !== null && target ? target.updatedAt : null;
  const requestKey = targetId !== null && targetUpdatedAt !== null ? `${targetId}:${targetUpdatedAt}` : null;

  const cached = targetId !== null ? previewCache.get(targetId) : undefined;
  const freshCached = cached && cached.updatedAt === targetUpdatedAt ? cached : null;

  const [outcome, setOutcome] = useState<RequestOutcome | null>(null);

  useEffect(() => {
    setOutcome((prev) => (prev && prev.key !== requestKey ? null : prev));
    if (targetId === null || targetUpdatedAt === null || requestKey === null || freshCached !== null) return;
    let controller: AbortController | null = null;
    const timer = setTimeout(() => {
      controller = new AbortController();
      const { signal } = controller;
      void withReadRetry((s) => fetcher(targetId, s), signal).then(
        (layout) => {
          if (signal.aborted) return;
          const entry = { updatedAt: targetUpdatedAt, ...layoutArrangement(layout) };
          previewCache.set(targetId, entry);
          setOutcome({ key: requestKey, status: "ready" });
        },
        () => {
          if (signal.aborted) return;
          setOutcome({ key: requestKey, status: "error" });
        },
      );
    }, LAYOUT_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller?.abort();
    };
  }, [targetId, targetUpdatedAt, requestKey, freshCached, fetcher]);

  if (targetId === null || targetUpdatedAt === null || requestKey === null) return { status: "idle" };
  if (freshCached) return { status: "ready", entry: freshCached };
  if (outcome && outcome.key === requestKey && outcome.status === "error") return { status: "error" };
  return { status: "loading" };
}
