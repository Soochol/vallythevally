import { lazy, Suspense } from "react";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type ChartPop } from "../../stores/selection";
import { loadIndicatorWindow } from "./IndicatorWindowSlot";
import { cellSelector } from "./open";

const loadIndicatorPopover = () => import("../indicator-dialog/IndicatorPopover");
const loadIndicatorCard = () => import("./IndicatorCard");
const IndicatorCard = lazy(() => loadIndicatorCard().then((module) => ({ default: module.IndicatorCard })));
const IndicatorPopover = lazy(() => loadIndicatorPopover().then((module) => ({ default: module.IndicatorPopover })));

export function preloadChartPops(): void {
  void loadIndicatorPopover().catch(() => {});
  void loadIndicatorCard().catch(() => {});
  void loadIndicatorWindow().catch(() => {});
}

export function ChartPopHost() {
  const pop = useSelectionStore((s) => s.chartPop);
  const close = useSelectionStore((s) => s.closeChartPop);
  const exists = useLayoutStore((s) => {
    if (!pop) return false;
    const cell = chartWindows(s.layout).find((item) => item.id === pop.cellId);
    if (cell === undefined) return false;
    if (pop.kind === "indicator") return cell.chartSettings.indicators.some((item) => item.id === pop.indicatorId);
    const { target } = pop;
    return cell.chartSettings.indicators.some((item) => (target.kind === "group" ? item.spec.kind === "ma" : item.id === target.indicatorId));
  });
  if (!pop || !exists) return null;
  if (pop.kind === "legend") return <Suspense key={`legend:${pop.cellId}:${JSON.stringify(pop.target)}`} fallback={null}><IndicatorCard cellId={pop.cellId} target={pop.target} onClose={close} /></Suspense>;
  if (!pop.anchor.isConnected) return null;
  return <IndicatorBubble key={`indicator:${pop.cellId}`} pop={pop} onClose={close} />;
}

function IndicatorBubble({ pop, onClose }: { pop: Extract<ChartPop, { kind: "indicator" }>; onClose(): void }) {
  const selectIndicator = (indicatorId: string) => {
    const nextAnchor = document.querySelector<HTMLElement>(
      `${cellSelector(pop.cellId)} [data-indicator-edit="${CSS.escape(indicatorId)}"]`,
    ) ?? pop.anchor;
    useSelectionStore.getState().openChartPop({
      kind: "indicator",
      cellId: pop.cellId,
      indicatorId,
      field: null,
      anchor: nextAnchor,
    });
  };
  return (
    <Suspense fallback={null}>
      <IndicatorPopover
        cellId={pop.cellId}
        indicatorId={pop.indicatorId}
        anchor={pop.anchor}
        field={pop.field}
        onSelect={selectIndicator}
        onClose={onClose}
      />
    </Suspense>
  );
}
