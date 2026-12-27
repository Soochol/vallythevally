import { isCustom } from "../../chart/indicators/custom";
import { periodProfileOf, type IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { customConfigsOf, drawsNothing, isDrawable, nothingToDraw, type DrawableEntry } from "../indicator-dialog/customConfig";
import { useSelectionStore } from "../../stores/selection";
import { newCustomIndicator } from "../indicator-dialog/newCustomIndicator";
import { removeIndicatorsWithUndo, removeIndicatorWithUndo, restoreIndicators } from "../indicator-inspector/removalUndo";
import { addIndicatorCommand } from "./execute";
import { forgetRemembered, rememberedOf } from "./memory";

export function toggleCustomIndicator(cellId: WindowId, entry: LibraryEntry): void {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell) return;
  const existing = customConfigsOf(cell.chartSettings, entry.id);
  if (existing.length > 0) return removeIndicatorsWithUndo(cellId, existing, `‘${entry.name}’ 지표 ${existing.length}개를 지웠습니다`);
  const profile = periodProfileOf(cell.period);
  const memory = `custom:${entry.id}` as const;
  const last = rememberedOf(cellId, profile, memory);
  if (last.length > 0) {
    forgetRemembered(cellId, profile, memory);
    return restoreIndicators(cellId, last);
  }
  if (!isDrawable(entry)) return;
  if (drawsNothing(entry)) return useSelectionStore.getState().showToast(nothingToDraw(entry.name));
  const { spec, style, placement } = newCustomIndicator(entry, cell.chartSettings.indicators);
  addIndicatorCommand(cellId, spec, style, placement);
}

export function takeOffChart(cellId: WindowId, configs: readonly IndicatorConfig[], name: string): void {
  const text = `‘${name}’ 지표를 차트에서 뺐습니다`;
  if (configs.length === 1) removeIndicatorWithUndo(cellId, configs[0]!, text);
  else removeIndicatorsWithUndo(cellId, configs, text);
}

export function resetCustomIndicator(cellId: WindowId, config: IndicatorConfig, entry: DrawableEntry): void {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell || !isCustom(config.spec)) return;
  const fresh = newCustomIndicator(entry, cell.chartSettings.indicators.filter((item) => item.id !== config.id));
  useLayoutStore.getState().updateIndicator(cellId, config.id, { spec: fresh.spec, style: fresh.style });
  useLayoutStore.getState().setIndicatorPlacement(cellId, config.id, fresh.placement);
}
