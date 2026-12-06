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

export type HoveredLayoutPreview =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly entry: LayoutPreviewEntry }
  | { readonly status: "error" };

type SettledPreview =
  | { readonly seq: number; readonly status: "ready"; readonly entry: LayoutPreviewEntry }
  | { readonly seq: number; readonly status: "error" };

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
}): HoveredLayoutPreview {
  const { active, target, currentId, fetcher = fetchLayout } = options;
  const targetId = active && target && target.id !== currentId ? target.id : null;
  const targetUpdatedAt = targetId !== null && target ? target.updatedAt : null;
  const requestKey = targetId !== null && targetUpdatedAt !== null ? `${targetId}:${targetUpdatedAt}` : null;

  const cached = targetId !== null ? previewCache.get(targetId) : undefined;
  const freshCached = cached && cached.updatedAt === targetUpdatedAt ? cached : null;

  const [attempt, setAttempt] = useState<{ readonly key: string | null; readonly seq: number }>({
    key: requestKey,
    seq: 0,
  });
  if (attempt.key !== requestKey) {
    setAttempt({ key: requestKey, seq: attempt.seq + 1 });
  }
  const activeSeq = attempt.key === requestKey ? attempt.seq : attempt.seq + 1;
  const [settled, setSettled] = useState<SettledPreview | null>(null);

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
          setSettled({ seq: activeSeq, status: "ready", entry });
        },
        () => {
          if (signal.aborted) return;
          setSettled({ seq: activeSeq, status: "error" });
        },
      );
    }, LAYOUT_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller?.abort();
    };
  }, [targetId, targetUpdatedAt, activeSeq, freshCached, fetcher]);

  if (targetId === null || targetUpdatedAt === null) return { status: "idle" };
  if (freshCached) return { status: "ready", entry: freshCached };
  if (settled && settled.seq === activeSeq) {
    return settled.status === "ready" ? { status: "ready", entry: settled.entry } : { status: "error" };
  }
  return { status: "loading" };
}
