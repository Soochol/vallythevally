import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { useSelectionStore, type AddSection, type LegendTarget } from "../../stores/selection";
import { sameJsonValue } from "../../chart/settings";

export const CHART_POP_TRIGGERS = "[data-indicator-edit],[data-indicator-token],[data-indicator-group-name],[data-indicator-add-line],[data-chart-pop-opener],[data-indicator-command=\"settings\"]";

const isDesktopViewport = (): boolean => typeof matchMedia === "function" && matchMedia(DESKTOP_QUERY).matches;

export const cellSelector = (cellId: WindowId): string => `[data-cell="${CSS.escape(cellId)}"]`;

const FLASH_MS = 1600;
const flashes = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function flashLegendRows(cellId: WindowId, indicatorIds: readonly string[]): void {
  const cell = document.querySelector(cellSelector(cellId));
  for (const id of indicatorIds) {
    const escaped = CSS.escape(id);
    for (const row of cell?.querySelectorAll<HTMLElement>(`[data-indicator-row="${escaped}"], [data-indicator-group-item="${escaped}"]`) ?? []) {
      if (row.closest("[data-legend-projection]")) continue;
      clearTimeout(flashes.get(row));
      row.dataset.flash = "";
      flashes.set(row, setTimeout(() => delete row.dataset.flash, FLASH_MS));
    }
  }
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
  const current = selection.chartPop;
  if (current?.kind === "indicator" && current.cellId === cellId && current.indicatorId === indicatorId) {
    if (field !== null) selection.openChartPop({ ...current, field });
    return;
  }
  selection.openChartPop({ kind: "indicator", cellId, indicatorId, field, anchor });
}

export function openIndicatorAdd(cellId: WindowId, section: AddSection = "indicators"): void {
  useSelectionStore.getState().openIndicatorWindow(cellId, "indicators", section);
}
