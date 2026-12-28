import { useCodePanel, type CodeTarget } from "../../stores/codePanel";
import { ensureCustomIndicators, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { toggleCustomIndicator } from "../indicator-command/customActions";
import { customConfigsOf, drawsNothing } from "../indicator-dialog/customConfig";
import { resolveCode, type CodeRequest } from "./resolveCode";

function putBackOnChart(request: CodeRequest, target: CodeTarget): void {
  if (request.from !== "login" || request.marker.kind !== "mine" || !request.marker.onChart || target.kind === "strategy") return;
  const cell = chartWindows(useLayoutStore.getState().layout).find((chart) => chart.id === target.chart);
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === (target.kind === "mine" ? target.indicatorId : null));
  if (cell && entry && customConfigsOf(cell.chartSettings, entry.id).length === 0 && !drawsNothing(entry)) toggleCustomIndicator(cell.id, entry);
}

export async function requestCode(request: CodeRequest): Promise<CodeTarget | null> {
  if (request.from === "rail") {
    if (request.page === "workspace" && request.last?.kind === "mine" && useCustomIndicators.getState().status !== "ready") await ensureCustomIndicators();
    if (useCodePanel.getState().target !== null) return null;
  }
  const { status, entries } = useCustomIndicators.getState();
  const { activeCell, showToast } = useSelectionStore.getState();
  const charts = chartWindows(useLayoutStore.getState().layout);
  const resolved = resolveCode(request, { charts, activeCell, entries: status === "ready" ? entries : null });
  if ("refused" in resolved) {
    if (resolved.refused === "no-chart" && request.from !== "login") showToast("차트 창이 있어야 코드 판을 열 수 있습니다");
    return null;
  }
  putBackOnChart(request, resolved);
  useCodePanel.getState().openCode(resolved, request.from === "screener" ? request.link : undefined);
  return resolved;
}
