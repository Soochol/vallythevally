import { type KeyboardEvent, Suspense, useId, useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { useCell } from "../../stores/layout";
import { type ChartSettingsPanelState, type ChartSettingsPanelTab, useSelectionStore } from "../../stores/selection";
import { ChartSettingsSections, useChartSettingsModified } from "../chart-settings/ChartSettingsDialog";
import { Popover } from "../../ui/Popover";
import { OVERLAY_GAP } from "../../ui/position";
import { IndicatorAdd } from "./IndicatorAdd";
import { IndicatorDetail } from "./IndicatorDetail";
import { cellSelector } from "./open";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";

const MIN_HEIGHT_BELOW_OPENER = 360;

const TABS: readonly { id: ChartSettingsPanelTab; label: string }[] = [
  { id: "indicators", label: "지표" },
  { id: "settings", label: "차트 설정" },
];

const restoreFocus = (target: HTMLElement | null) => {
  if (target?.isConnected) target.focus({ preventScroll: true });
};

function chartPanelOpener(cellId: WindowId): HTMLElement | null {
  const id = CSS.escape(cellId);
  const toggle = [...document.querySelectorAll<HTMLElement>(`[data-chart-panel-toggle="${id}"]`)].find((button) => button.closest("[popover]") === null);
  return toggle
    ?? document.querySelector<HTMLElement>(`[data-chart-panel-more="${id}"]`)
    ?? document.querySelector<HTMLElement>(cellSelector(cellId));
}

function topBelowOpener(cellId: WindowId): number {
  const bottom = chartPanelOpener(cellId)?.getBoundingClientRect().bottom;
  return bottom !== undefined && innerHeight - bottom >= MIN_HEIGHT_BELOW_OPENER ? bottom + OVERLAY_GAP : 0;
}

function shouldKeepChartSettingsPanelOpen(cellId: WindowId, target: Node): boolean {
  const element = target instanceof Element ? target : target.parentElement;
  if (element === null) return false;
  if (element.closest(`[data-chart-panel-toggle="${CSS.escape(cellId)}"]`) !== null) return true;
  if (element.closest(`[data-chart-period-cell="${CSS.escape(cellId)}"]`) !== null) return true;
  if (element.closest(".desktop-topbar") !== null) return true;
  if (element.closest("[data-layer-passthrough]") !== null) return true;
  return element.closest(`[data-cell="${CSS.escape(cellId)}"]`) !== null
    && element.closest("[data-indicator-command]") !== null;
}

export function ChartSettingsPanel({ cellId }: { cellId: WindowId }) {
  const panel = useSelectionStore((s) => s.chartSettingsPanels[cellId] ?? null);
  return panel === null ? null : <OpenPanel cellId={cellId} panel={panel} />;
}

function OpenPanel({ cellId, panel }: { cellId: WindowId; panel: ChartSettingsPanelState }) {
  const cell = useCell(cellId);
  const settingsModified = useChartSettingsModified(cell);
  const id = useId();
  const opener = useRef(chartPanelOpener(cellId));
  const { closeChartSettingsPanel, closeChartSettingsPanelDetail, openChartSettingsPanel, openChartSettingsPanelDetail, setChartSettingsPanelAddSection } = useSelectionStore.getState();
  const showingDetail = panel.tab === "indicators" && panel.detail !== null;

  const addedCount = cell.chartSettings.indicators.length + cell.chartSettings.compare.length;
  const tabDomId = (tab: ChartSettingsPanelTab) => `${id}-${tab}`;
  const close = (reason: "escape" | "outside") => {
    if (reason === "outside") return closeChartSettingsPanel(cellId);
    if (showingDetail) return closeChartSettingsPanelDetail(cellId, true);
    closeChartSettingsPanel(cellId);
    restoreFocus(chartPanelOpener(cellId));
  };
  const selectTab = (tab: ChartSettingsPanelTab) => openChartSettingsPanel(cellId, tab);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: ChartSettingsPanelTab = panel.tab === "indicators" ? "settings" : "indicators";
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
    <Popover
      solid
      settings
      follow
      blockChartKeys={false}
      anchor={opener}
      anchorRect={() => chartPanelOpener(cellId)?.getBoundingClientRect()}
      minTop={() => topBelowOpener(cellId)}
      isInside={(target) => shouldKeepChartSettingsPanelOpen(cellId, target)}
      restoreFocus={false}
      onClose={close}
      role="dialog"
      aria-label="차트 설정 패널"
      data-chart-settings-panel={cellId}
      data-chart-control=""
      className="crp-panel phone:hidden"
      onKeyDown={onPanelKeyDown}
    >
      <header className="crp-head">
        <div className="ui-seg pop-seg-full" data-variant="plain" role="tablist" aria-label="차트 설정 패널" onKeyDown={onTabKeyDown}>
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
      </header>
      <div className="crp-body">
        {panel.tab === "indicators" ? (
          <Suspense fallback={null}>
            <IndicatorAdd
              cellId={cellId}
              section={panel.addSection}
              focusNonce={panel.focusNonce}
              onSection={(section) => setChartSettingsPanelAddSection(cellId, section)}
              inline={{
                detail: panel.detail,
                onDetail: (detail) => (detail ? openChartSettingsPanelDetail(cellId, detail) : closeChartSettingsPanelDetail(cellId)),
                renderDetail: (detail) => <IndicatorDetail cellId={cellId} detail={detail} />,
              }}
            />
          </Suspense>
        ) : (
          <ChartSettingsSections cellId={cellId} embedded />
        )}
      </div>
    </Popover>
  );
}
