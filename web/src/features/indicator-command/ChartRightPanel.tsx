import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import type { IndicatorKind } from "../../chart/indicators/kinds";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { useCell } from "../../stores/layout";
import { type ChartRightPanelTab, useSelectionStore } from "../../stores/selection";
import { ChartSettingsSections, useChartSettingsModified } from "../chart-settings/ChartSettingsDialog";
import { CloseIcon } from "../../ui/icons";
import { hasBlockingLayer } from "../../ui/topLayer";
import { IndicatorAddPanel } from "./IndicatorAddPanel";
import { IndicatorDetailPanel } from "./IndicatorDetailPanel";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";

export const CHART_RIGHT_PANEL_DOCK_MIN_WIDTH = 620;

const TABS: readonly { id: ChartRightPanelTab; label: string }[] = [
  { id: "indicators", label: "지표" },
  { id: "settings", label: "차트 설정" },
];

const restoreFocus = (target: HTMLElement | null) => {
  if (target?.isConnected) target.focus({ preventScroll: true });
};

function focusChartPanelOpener(cellId: WindowId) {
  const id = CSS.escape(cellId);
  const opener = document.querySelector<HTMLElement>(`[data-chart-panel-toggle="${id}"]`)
    ?? document.querySelector<HTMLElement>(`[data-chart-panel-more="${id}"]`);
  opener?.focus();
}

function shouldKeepChartRightPanelOpen(cellId: WindowId, target: Node): boolean {
  const element = target instanceof Element ? target : target.parentElement;
  if (element === null) return false;
  if (element.closest(`[data-chart-panel-toggle="${CSS.escape(cellId)}"]`) !== null) return true;
  if (element.closest(`[data-chart-period-cell="${CSS.escape(cellId)}"]`) !== null) return true;
  if (element.closest(".desktop-topbar") !== null) return true;
  if (element.closest("[data-layer-passthrough]") !== null) return true;
  return element.closest(`[data-cell="${CSS.escape(cellId)}"]`) !== null
    && element.closest("[data-indicator-edit], [data-indicator-token], [data-indicator-command]") !== null;
}

export function ChartRightPanel({ cellId, overlay }: { cellId: WindowId; overlay: boolean }) {
  const panel = useSelectionStore((s) => s.chartRightPanels[cellId] ?? null);
  const cell = useCell(cellId);
  const settingsModified = useChartSettingsModified(cell);
  const id = useId();
  const rootRef = useRef<HTMLElement>(null);
  const open = panel !== null;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const sel = useSelectionStore.getState();
      if (sel.dialog !== null || sel.chartPop !== null) return;
      const inside = event.target instanceof Node && rootRef.current?.contains(event.target) === true;
      if (!inside && sel.activeCell !== cellId) return;
      const currentPanel = sel.chartRightPanels[cellId];
      if (currentPanel?.tab === "indicators" && currentPanel.detail !== null) {
        event.preventDefault();
        if (currentPanel.entry === "legend") {
          const target = currentPanel.returnFocus;
          sel.closeChartRightPanel(cellId);
          restoreFocus(target);
          return;
        }
        sel.closeChartRightPanelDetail(cellId, true);
        return;
      }
      event.preventDefault();
      sel.closeChartRightPanel(cellId);
      if (inside) {
        focusChartPanelOpener(cellId);
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target)) return;
      const sel = useSelectionStore.getState();
      if (sel.dialog !== null || sel.chartPop !== null || hasBlockingLayer()) return;
      if (shouldKeepChartRightPanelOpen(cellId, target)) return;
      sel.closeChartRightPanel(cellId);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, cellId]);

  if (!panel) return null;

  const addedCount = cell.chartSettings.indicators.length + cell.chartSettings.compare.length;
  const tabDomId = (tab: ChartRightPanelTab) => `${id}-${tab}`;
  const close = () => {
    const sel = useSelectionStore.getState();
    const currentPanel = sel.chartRightPanels[cellId];
    sel.closeChartRightPanel(cellId);
    if (currentPanel?.entry === "legend") restoreFocus(currentPanel.returnFocus);
  };
  const dismissDetail = () => {
    const sel = useSelectionStore.getState();
    const currentPanel = sel.chartRightPanels[cellId];
    if (currentPanel?.entry === "legend") {
      sel.closeChartRightPanel(cellId);
      restoreFocus(currentPanel.returnFocus);
      return;
    }
    sel.closeChartRightPanelDetail(cellId, true);
  };
  const selectTab = (tab: ChartRightPanelTab) => useSelectionStore.getState().openChartRightPanel(cellId, tab);
  const openDetail = (kind: IndicatorKind) => {
    const first = cell.chartSettings.indicators.find((item) => item.spec.kind === kind);
    if (!first) return;
    useSelectionStore.getState().openChartRightPanelDetail(cellId, {
      kind,
      indicatorId: first.id,
      field: null,
    });
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: ChartRightPanelTab = panel.tab === "indicators" ? "settings" : "indicators";
    selectTab(next);
    document.getElementById(tabDomId(next))?.focus();
  };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const command = isUndoKey(event.nativeEvent);
    if (!command || isTypingTarget(event.target)) return;
    event.preventDefault();
    undoChartSettings({ kind: "open" }, command === "redo");
  };

  return (
    <aside
      ref={rootRef}
      role="complementary"
      aria-label="차트 설정 패널"
      data-chart-right-panel={cellId}
      data-overlay={overlay ? "true" : undefined}
      data-chart-control=""
      data-chart-escape-owner=""
      className="crp-panel phone:hidden"
      onKeyDown={onPanelKeyDown}
    >
      <header className="crp-head">
        <div className="ui-seg crp-tabs" data-variant="plain" data-size="sm" role="tablist" aria-label="차트 우측 패널" onKeyDown={onTabKeyDown}>
          {TABS.map((item) => (
            <button
              key={item.id}
              id={tabDomId(item.id)}
              type="button"
              role="tab"
              aria-selected={panel.tab === item.id}
              data-modified={item.id === "settings" && settingsModified ? "true" : undefined}
              className="ui-seg-item crp-tab"
              onClick={() => selectTab(item.id)}
            >
              <span className="tabular-nums">{item.id === "indicators" && addedCount > 0 ? `${item.label} ${addedCount}` : item.label}</span>
              {item.id === "settings" && <span aria-hidden="true" className="crp-mod-dot" />}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn crp-close" aria-label="패널 닫기" onClick={close}>
          <CloseIcon size={14} />
        </button>
      </header>
      <div className="crp-body">
        {panel.tab === "indicators" ? (
          <>
            <IndicatorAddPanel
              cellId={cellId}
              section={panel.addSection}
              focusNonce={panel.focusNonce}
              embedded
              hidden={panel.detail !== null}
              onSection={(section) => useSelectionStore.getState().setChartRightPanelAddSection(cellId, section)}
              onConfigure={openDetail}
            />
            {panel.detail !== null && <IndicatorDetailPanel cellId={cellId} detail={panel.detail} onDismiss={dismissDetail} />}
          </>
        ) : (
          <ChartSettingsSections cellId={cellId} embedded />
        )}
      </div>
    </aside>
  );
}
