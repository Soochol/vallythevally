import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore, type ChartWindowState, type SimilarWindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";

type WorkspaceLayout = ReturnType<typeof useLayoutStore.getState>["layout"];

export function isChartLinkedToSimilar(chart: ChartWindowState, sim: SimilarWindowState): boolean {
  return (chart.link !== null && sim.link === chart.link) || sim.link === null;
}

export function findSimilarWindowForCell(layout: WorkspaceLayout, cellId: WindowId): SimilarWindowState | null {
  const chart = chartWindows(layout).find((c) => c.id === cellId);
  if (!chart) return null;
  const similars = layout.windows.filter((w): w is SimilarWindowState => w.kind === "similar");
  if (similars.length === 0) return null;
  if (chart.link !== null) {
    const exact = similars.find((w) => w.link === chart.link);
    if (exact) return exact;
  }
  return similars.find((w) => w.link === null) ?? null;
}

export function findTargetChartForSimilar(
  winId: WindowId,
  explicitCellId?: WindowId,
): ChartWindowState | null {
  const layout = useLayoutStore.getState().layout;
  const charts = chartWindows(layout);
  if (charts.length === 0) return null;
  if (explicitCellId) {
    const explicit = charts.find((c) => c.id === explicitCellId);
    if (explicit) return explicit;
  }
  const simWin = layout.windows.find((w): w is SimilarWindowState => w.id === winId && w.kind === "similar");
  if (simWin && simWin.link !== null) {
    const linked = charts.find((c) => c.link === simWin.link);
    if (linked) return linked;
  }
  const entry = useSimilarStore.getState().windows[winId];
  if (entry) {
    const nav = entry.nav;
    if (nav.kind === "case") {
      const target = charts.find((c) => c.id === nav.cellId);
      if (target) return target;
    }
    if (nav.kind === "free" && !nav.dismissed) {
      const target = charts.find((c) => c.id === nav.cellId);
      if (target) return target;
    }
  }
  const activeCell = useSelectionStore.getState().activeCell;
  return charts.find((c) => c.id === activeCell) ?? charts[0] ?? null;
}

export function useSimilarWindowForCell(cellId: WindowId): SimilarWindowState | null {
  return useLayoutStore((s) => findSimilarWindowForCell(s.layout, cellId));
}
