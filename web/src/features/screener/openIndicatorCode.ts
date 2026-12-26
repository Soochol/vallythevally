import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import type { ScriptSpan } from "../../wasm/script/script.js";
import { customConfigsOf } from "../indicator-dialog/customConfig";

export function openIndicatorCodeOnDesktop(indicatorId: string | null, reveal?: ScriptSpan): void {
  const charts = chartWindows(useLayoutStore.getState().layout);
  const { activeCell, closeDialog, showToast } = useSelectionStore.getState();
  const drawing = charts.filter((chart) => indicatorId !== null && customConfigsOf(chart.chartSettings, indicatorId).length > 0);
  const cell = drawing.find((chart) => chart.id === activeCell) ?? drawing[0] ?? charts.find((chart) => chart.id === activeCell) ?? charts[0];
  if (!cell) return showToast("차트 창이 있어야 코드 판을 열 수 있습니다");
  closeDialog();
  const { openCode } = useCustomIndicatorPanel.getState();
  if (indicatorId === null) return openCode({ kind: "new", cellId: cell.id });
  const configId = customConfigsOf(cell.chartSettings, indicatorId)[0]?.id ?? null;
  openCode({ kind: "mine", indicatorId, configId, cellId: cell.id, ...(reveal ? { reveal } : {}) });
}
