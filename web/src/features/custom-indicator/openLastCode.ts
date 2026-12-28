import { opensAsCode } from "../../chart/indicators/kinds";
import { readLastCode, type LastCode } from "../../persist/lastCode";
import { useCodePanel, type CodeTarget } from "../../stores/codePanel";
import { ensureCustomIndicators, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { customConfigsOf } from "../indicator-dialog/customConfig";

type ChartCell = ReturnType<typeof chartWindows>[number];

function builtinTarget({ configId, indicator }: Extract<LastCode, { kind: "builtin" }>, active: ChartCell, charts: readonly ChartCell[]): CodeTarget | null {
  const holds = (chart: ChartCell) => chart.chartSettings.indicators.some((config) => config.id === configId);
  if (holds(active)) return { kind: "builtin", configId, chart: active.id, beside: active.id };
  const same = active.chartSettings.indicators.find((config) => config.spec.kind === indicator && opensAsCode(config.spec));
  if (same) return { kind: "builtin", configId: same.id, chart: active.id, beside: active.id };
  const other = charts.find(holds);
  return other ? { kind: "builtin", configId, chart: other.id, beside: other.id } : null;
}

function mineTarget(indicatorId: string, active: ChartCell): CodeTarget | null {
  const { status, entries } = useCustomIndicators.getState();
  if (status === "ready" && !entries.some((entry) => entry.id === indicatorId)) return null;
  return { kind: "mine", indicatorId, configId: customConfigsOf(active.chartSettings, indicatorId)[0]?.id ?? null, chart: active.id, beside: active.id };
}

export async function openLastCode(): Promise<void> {
  const last = readLastCode();
  if (last?.kind === "mine" && useCustomIndicators.getState().status !== "ready") await ensureCustomIndicators();
  const { target, openCode } = useCodePanel.getState();
  if (target !== null) return;
  const { activeCell, showToast } = useSelectionStore.getState();
  const charts = chartWindows(useLayoutStore.getState().layout);
  const active = charts.find((chart) => chart.id === activeCell) ?? charts[0];
  if (!active) return showToast("차트 창이 있어야 코드 판을 열 수 있습니다");
  const held = last === null ? null : last.kind === "mine" ? mineTarget(last.indicatorId, active) : builtinTarget(last, active, charts);
  openCode(held ?? { kind: "new", chart: active.id, beside: active.id });
}
