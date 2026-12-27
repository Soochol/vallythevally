import { opensAsCode } from "../../chart/indicators/kinds";
import { readLastCode, type LastCode } from "../../persist/lastCode";
import { useCustomIndicatorPanel, type CustomCodeTarget } from "../../stores/customIndicatorPanel";
import { ensureCustomIndicators, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { customConfigsOf } from "../indicator-dialog/customConfig";

type ChartCell = ReturnType<typeof chartWindows>[number];

function builtinTarget({ configId, indicator }: Extract<LastCode, { kind: "builtin" }>, active: ChartCell, charts: readonly ChartCell[]): CustomCodeTarget | null {
  const holds = (chart: ChartCell) => chart.chartSettings.indicators.some((config) => config.id === configId);
  if (holds(active)) return { kind: "builtin", configId, cellId: active.id };
  const same = active.chartSettings.indicators.find((config) => config.spec.kind === indicator && opensAsCode(config.spec));
  if (same) return { kind: "builtin", configId: same.id, cellId: active.id };
  const other = charts.find(holds);
  return other ? { kind: "builtin", configId, cellId: other.id } : null;
}

function mineTarget(indicatorId: string, active: ChartCell): CustomCodeTarget | null {
  const { status, entries } = useCustomIndicators.getState();
  if (status === "ready" && !entries.some((entry) => entry.id === indicatorId)) return null;
  return { kind: "mine", indicatorId, configId: customConfigsOf(active.chartSettings, indicatorId)[0]?.id ?? null, cellId: active.id };
}

export async function openLastCode(): Promise<void> {
  const last = readLastCode();
  if (last?.kind === "mine" && useCustomIndicators.getState().status !== "ready") await ensureCustomIndicators();
  const { target, openCode } = useCustomIndicatorPanel.getState();
  if (target !== null) return;
  const { activeCell, showToast } = useSelectionStore.getState();
  const charts = chartWindows(useLayoutStore.getState().layout);
  const active = charts.find((chart) => chart.id === activeCell) ?? charts[0];
  if (!active) return showToast("차트 창이 있어야 코드 판을 열 수 있습니다");
  const held = last === null ? null : last.kind === "mine" ? mineTarget(last.indicatorId, active) : builtinTarget(last, active, charts);
  openCode(held ?? { kind: "new", cellId: active.id });
}
