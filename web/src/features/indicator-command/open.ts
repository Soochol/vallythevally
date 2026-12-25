import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type AddSection, type LegendTarget } from "../../stores/selection";
import { sameJsonValue } from "../../chart/settings";

export const CHART_POP_TRIGGERS = "[data-indicator-edit],[data-indicator-token],[data-indicator-group-name],[data-indicator-add-line],[data-chart-pop-opener]";

const shown = (element: HTMLElement | null): element is HTMLElement => element !== null && element.getClientRects().length > 0;
const isDesktopViewport = (): boolean => typeof matchMedia === "function" && matchMedia(DESKTOP_QUERY).matches;

export const cellSelector = (cellId: WindowId): string => `[data-cell="${CSS.escape(cellId)}"]`;

export function addAnchorOf(cellId: WindowId): HTMLElement | null {
  for (const opener of document.querySelectorAll<HTMLElement>('[data-chart-pop-opener="add"]')) if (shown(opener)) return opener;
  return document.querySelector<HTMLElement>(cellSelector(cellId));
}

function legendSelector(target: LegendTarget): string {
  switch (target.kind) {
    case "value": {
      const id = CSS.escape(target.indicatorId);
      const token = `[data-indicator-row="${id}"] [data-indicator-token="${CSS.escape(target.field)}"]`;
      return target.field === "period" ? `${token}, [data-indicator-group-item="${id}"]` : token;
    }
    case "name":
      return `[data-indicator-row="${CSS.escape(target.indicatorId)}"] [data-indicator-edit]`;
    case "group":
      return `[data-indicator-group="ma:${target.method}"] [data-indicator-group-name]`;
  }
}

export function legendAnchor(cellId: WindowId, target: LegendTarget): HTMLElement | null {
  const found = document.querySelector(cellSelector(cellId))?.querySelectorAll<HTMLElement>(legendSelector(target)) ?? [];
  return [...found].find((element) => element.closest("[data-legend-projection]") === null) ?? null;
}

export function openLegendPop(cellId: WindowId, target: LegendTarget): void {
  const selection = useSelectionStore.getState();
  const current = selection.chartPop;
  if (current?.kind === "legend" && current.cellId === cellId && sameJsonValue(current.target, target)) return selection.closeChartPop();
  selection.openChartPop({ kind: "legend", cellId, target });
}

export function openIndicatorBubble(cellId: WindowId, indicatorId: string, anchor: HTMLElement, field: string | null = null): void {
  if (isDesktopViewport()) return openLegendPop(cellId, field === null ? { kind: "name", indicatorId } : { kind: "value", indicatorId, field });
  const selection = useSelectionStore.getState();
  const panelEl = document.querySelector<HTMLElement>(`[data-chart-settings-panel="${CSS.escape(cellId)}"]`);
  if (shown(panelEl)) {
    const indicator = chartWindows(useLayoutStore.getState().layout)
      .find((cell) => cell.id === cellId)
      ?.chartSettings.indicators.find((item) => item.id === indicatorId);
    if (indicator) {
      selection.openChartSettingsPanelDetail(
        cellId,
        { kind: indicator.spec.kind, indicatorId, field },
        { fromLegend: true, returnFocus: anchor },
      );
      return;
    }
  }
  const current = selection.chartPop;
  if (current?.kind === "indicator" && current.cellId === cellId && current.indicatorId === indicatorId) {
    if (field !== null) selection.openChartPop({ ...current, field });
    return;
  }
  selection.openChartPop({ kind: "indicator", cellId, indicatorId, field, anchor });
}

export function toggleChartSettings(cellId: WindowId, anchor: HTMLElement): void {
  const selection = useSelectionStore.getState();
  if (selection.chartSettingsPanels[cellId] !== undefined) {
    selection.openChartSettingsPanel(cellId, "settings");
    return;
  }
  const current = selection.chartPop;
  if (current?.kind === "settings" && current.cellId === cellId && current.anchor === anchor) return selection.closeChartPop();
  selection.openChartPop({ kind: "settings", cellId, anchor });
}

export function openIndicatorAdd(cellId: WindowId, section: AddSection = "indicators"): void {
  const selection = useSelectionStore.getState();
  if (selection.chartSettingsPanels[cellId] !== undefined) {
    selection.openChartSettingsPanel(cellId, "indicators", section);
    return;
  }
  const anchor = addAnchorOf(cellId);
  if (anchor) selection.openChartPop({ kind: "add", cellId, section, anchor });
}
