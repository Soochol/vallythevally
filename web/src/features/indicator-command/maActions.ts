import type { MaMethod } from "../../api/generated/MaMethod";
import { initialColorsFor, isAnchoredVwap, KINDS, QUICK_MA_PERIODS, type IndicatorKind, type IndicatorSpec, type SpecOf } from "../../chart/indicators/kinds";
import { asOneSettingsStep } from "../../chart/settingsHistory";
import { periodProfileOf, placementOfConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { draftStyle, nextColor, startDraft } from "../indicator-dialog/indicatorForm";
import { removeIndicatorsWithUndo, restoreIndicators } from "../indicator-inspector/removalUndo";
import { addIndicatorCommand } from "./execute";
import { rememberedOf } from "./memory";

export function toggleMaPeriod(cellId: WindowId, period: number): void {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell) return;
  const settings = cell.chartSettings;
  const profile = periodProfileOf(cell.period);
  const existing = settings.indicators.filter((item) => item.spec.kind === "ma" && item.spec.period === period);
  if (existing.length > 0) return removeIndicatorsWithUndo(cellId, existing, `이동평균 ${period} ${existing.length}개를 지웠습니다`);
  const last = rememberedOf(cellId, profile, "ma").filter((item) => item.spec.kind === "ma" && item.spec.period === period);
  if (last.length > 0) return restoreIndicators(cellId, last.slice(0, 1));
  const spec: SpecOf<"ma"> = { kind: "ma", method: "sma", period };
  useLayoutStore.getState().addIndicator(cellId, spec, { colors: initialColorsFor(spec, nextColor(settings.indicators)), width: 1 }, "price");
}

export function addMaLine(cellId: WindowId, method: MaMethod): string | null {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell) return null;
  const { indicators } = cell.chartSettings;
  const used = new Set(indicators.flatMap((item) => (item.spec.kind === "ma" && item.spec.method === method ? [item.spec.period] : [])));
  const period = QUICK_MA_PERIODS.find((candidate) => !used.has(candidate));
  if (period === undefined) return null;
  const spec: SpecOf<"ma"> = { kind: "ma", method, period };
  return addIndicatorCommand(cellId, spec, { colors: initialColorsFor(spec, nextColor(indicators)), width: 1 }, "price");
}

const maGroup = (cellId: WindowId, method: MaMethod) =>
  chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId)?.chartSettings.indicators.filter((item) => item.spec.kind === "ma" && item.spec.method === method) ?? [];

export function toggleMaGroup(cellId: WindowId, method: MaMethod): void {
  const lines = maGroup(cellId, method);
  const visible = lines.every((line) => !line.visible);
  asOneSettingsStep(() => {
    for (const line of lines) useLayoutStore.getState().updateIndicator(cellId, line.id, { visible });
  });
}

export function removeMaGroup(cellId: WindowId, method: MaMethod): void {
  const lines = maGroup(cellId, method);
  removeIndicatorsWithUndo(cellId, lines, `${method === "ema" ? "이동평균 지수" : "이동평균"} ${lines.length}개를 지웠습니다`);
}

export function addDefaultIndicator(cellId: WindowId, kind: IndicatorKind): string | null {
  const cell = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId);
  if (!cell) return null;
  const spec = KINDS[kind].defaults;
  const draft = startDraft(null, kind);
  const style = draftStyle(draft, initialColorsFor(spec, nextColor(cell.chartSettings.indicators)));
  return addIndicatorCommand(cellId, spec, style, draft.placement);
}

function defaultSpecOf(spec: IndicatorSpec): IndicatorSpec {
  if (spec.kind === "ma") return spec;
  const defaults = KINDS[spec.kind].defaults;
  return isAnchoredVwap(spec) ? { ...defaults, anchorPreset: spec.anchorPreset, anchorTime: spec.anchorTime } as IndicatorSpec : defaults;
}

export function resetToDefaults(cellId: WindowId, indicatorId: string): void {
  const indicators = chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId)?.chartSettings.indicators ?? [];
  const config = indicators.find((item) => item.id === indicatorId);
  if (!config) return;
  const spec = defaultSpecOf(config.spec);
  const draft = startDraft(null, spec.kind);
  const style = draftStyle(draft, initialColorsFor(spec, nextColor(indicators.filter((item) => item.id !== indicatorId))));
  asOneSettingsStep(() => {
    useLayoutStore.getState().updateIndicator(cellId, indicatorId, { spec, style });
    if (placementOfConfig(config) !== draft.placement) useLayoutStore.getState().setIndicatorPlacement(cellId, indicatorId, draft.placement);
  });
}
