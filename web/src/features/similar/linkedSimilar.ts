import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore, type ChartWindowState, type SimilarWindowState } from "../../stores/layout";
import { isChartLinkedToSimilar, useSimilarStore } from "../../stores/similar";

export { isChartLinkedToSimilar };

type WorkspaceLayout = ReturnType<typeof useLayoutStore.getState>["layout"];

export function findSimilarWindowForCell(layout: WorkspaceLayout, cellId: WindowId): SimilarWindowState | null {
  const chart = chartWindows(layout).find((c) => c.id === cellId);
  if (!chart || chart.link === null) return null;
  return (
    layout.windows.find(
      (w): w is SimilarWindowState => w.kind === "similar" && isChartLinkedToSimilar(chart, w),
    ) ?? null
  );
}

export function findTargetChartForSimilar(
  winId: WindowId,
  explicitCellId?: WindowId,
): ChartWindowState | null {
  const layout = useLayoutStore.getState().layout;
  const charts = chartWindows(layout);
  if (charts.length === 0) return null;
  const simWin = layout.windows.find((w): w is SimilarWindowState => w.id === winId && w.kind === "similar");
  if (!simWin || simWin.link === null) return null;
  const isEligible = (chart: ChartWindowState) => isChartLinkedToSimilar(chart, simWin);

  if (explicitCellId) {
    const explicit = charts.find((c) => c.id === explicitCellId);
    if (explicit && isEligible(explicit)) return explicit;
  }

  const entry = useSimilarStore.getState().windows[winId];
  if (entry) {
    const nav = entry.nav;
    if (nav.kind === "case" || (nav.kind === "free" && !nav.dismissed)) {
      const target = charts.find((c) => c.id === nav.cellId);
      if (target && isEligible(target)) return target;
    }
  }
  return charts.find(isEligible) ?? null;
}

export function useSimilarWindowForCell(cellId: WindowId): SimilarWindowState | null {
  return useLayoutStore((s) => findSimilarWindowForCell(s.layout, cellId));
}
