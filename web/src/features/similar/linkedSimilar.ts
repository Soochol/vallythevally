import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore, type SimilarWindowState } from "../../stores/layout";

type WorkspaceLayout = ReturnType<typeof useLayoutStore.getState>["layout"];

export function findSimilarWindowForCell(layout: WorkspaceLayout, cellId: WindowId): SimilarWindowState | null {
  const chart = chartWindows(layout).find((c) => c.id === cellId);
  if (!chart) return null;
  const similars = layout.windows.filter((w): w is SimilarWindowState => w.kind === "similar");
  if (similars.length === 0) return null;
  if (chart.link !== null) {
    const exact = similars.find((w) => w.link === chart.link);
    if (exact) return exact;
  }
  const unlinked = similars.find((w) => w.link === null);
  if (unlinked) return unlinked;
  return chart.link === null ? similars[0] ?? null : null;
}

export function useSimilarWindowForCell(cellId: WindowId): SimilarWindowState | null {
  return useLayoutStore((s) => findSimilarWindowForCell(s.layout, cellId));
}
