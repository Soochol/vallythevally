import { type KeyboardEvent, lazy, Suspense, useRef } from "react";
import { isTypingTarget } from "../../lib/typingTarget";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type ChartPop } from "../../stores/selection";
import { Popover } from "../../ui/Popover";
import { IndicatorAdd, loadIndicatorAdd } from "./IndicatorAdd";
import { loadIndicatorDetail } from "./IndicatorDetail";
import { CHART_POP_TRIGGERS, cellSelector } from "./open";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";

const isTrigger = (target: Node): boolean => target instanceof Element && target.closest(CHART_POP_TRIGGERS) !== null;

function undoKeys(event: KeyboardEvent): void {
  const command = isUndoKey(event.nativeEvent);
  if (!command || isTypingTarget(event.target)) return;
  event.preventDefault();
  undoChartSettings({ kind: "open" }, command === "redo");
}

const loadChartSettings = () => import("../chart-settings/ChartSettingsDialog");
const loadIndicatorPopover = () => import("../indicator-dialog/IndicatorPopover");
const loadLegendPopover = () => import("./LegendPopover");
const LegendPopover = lazy(() => loadLegendPopover().then((module) => ({ default: module.LegendPopover })));
const ChartSettingsSections = lazy(() => loadChartSettings().then((module) => ({ default: module.ChartSettingsSections })));
const IndicatorPopover = lazy(() => loadIndicatorPopover().then((module) => ({ default: module.IndicatorPopover })));

export function preloadChartPops(): void {
  void loadChartSettings().catch(() => {});
  void loadIndicatorPopover().catch(() => {});
  void loadLegendPopover().catch(() => {});
  void loadIndicatorDetail().catch(() => {});
  void loadIndicatorAdd().catch(() => {});
}

export function ChartPopHost() {
  const pop = useSelectionStore((s) => s.chartPop);
  const close = useSelectionStore((s) => s.closeChartPop);
  const exists = useLayoutStore((s) => {
    if (!pop) return false;
    const cell = chartWindows(s.layout).find((item) => item.id === pop.cellId);
    if (cell === undefined) return false;
    if (pop.kind === "indicator") return cell.chartSettings.indicators.some((item) => item.id === pop.indicatorId);
    if (pop.kind !== "legend") return true;
    const { target } = pop;
    return cell.chartSettings.indicators.some((item) => (target.kind === "group" ? item.spec.kind === "ma" && item.spec.method === target.method : item.id === target.indicatorId));
  });
  if (!pop || !exists) return null;
  if (pop.kind === "legend") return <Suspense key={`legend:${pop.cellId}:${JSON.stringify(pop.target)}`} fallback={null}><LegendPopover cellId={pop.cellId} target={pop.target} onClose={close} /></Suspense>;
  if (!pop.anchor.isConnected) return null;
  if (pop.kind === "indicator") return <IndicatorBubble key={`indicator:${pop.cellId}`} pop={pop} onClose={close} />;
  if (pop.kind === "add") return <AddPopover key={`add:${pop.cellId}`} pop={pop} onClose={close} />;
  return <SettingsPopover key={`settings:${pop.cellId}`} pop={pop} onClose={close} />;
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

function AddPopover({ pop, onClose }: { pop: Extract<ChartPop, { kind: "add" }>; onClose(): void }) {
  const anchor = useRef(pop.anchor);
  return <Suspense fallback={null}>
    <Popover anchor={anchor} isInside={isTrigger} solid follow onClose={onClose} role="dialog" aria-label="지표 더하기" data-chart-control="" className="chart-pop" onKeyDown={undoKeys}>
      <IndicatorAdd cellId={pop.cellId} section={pop.section} autoFocus onSection={(section) => useSelectionStore.getState().openChartPop({ ...pop, section })} />
    </Popover>
  </Suspense>;
}

function SettingsPopover({ pop, onClose }: { pop: Extract<ChartPop, { kind: "settings" }>; onClose(): void }) {
  const anchor = useRef(pop.anchor);
  return <Suspense fallback={null}>
    <Popover anchor={anchor} isInside={isTrigger} solid follow onClose={onClose} role="dialog" aria-label="차트 설정" data-chart-control="" className="chart-pop" onKeyDown={undoKeys}>
      <ChartSettingsSections cellId={pop.cellId} onClose={onClose} />
    </Popover>
  </Suspense>;
}
