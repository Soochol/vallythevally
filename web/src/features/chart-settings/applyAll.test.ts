import { beforeEach, expect, test } from "vitest";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { clearSettingsHistory, undoChartSettings, watchChartSettings } from "../indicator-command/settingsHistory";
import { applyPeriodSettingsToAllWithUndo } from "./applyAll";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;

beforeEach(() => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useSelectionStore.getState().clearToasts();
  clearSettingsHistory();
});

test("같은 주기에 모두 적용은 성공 토스트와 1클릭 되돌리기를 제공하고 설정 히스토리를 오염시키지 않는다", () => {
  const stop = watchChartSettings(() => 0);
  try {
    const second = useLayoutStore.getState().addChart(CELL, null)!;
    useLayoutStore.getState().setPeriod(CELL, "3m");
    useLayoutStore.getState().setPeriod(second, "15m");
    useLayoutStore.getState().setStyle(CELL, "line");
    useLayoutStore.getState().setStyle(second, "bar");
    clearSettingsHistory();

    const result = applyPeriodSettingsToAllWithUndo(CELL)!;
    expect(result.appliedCount).toBe(2);
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.style).toBe("line");
    expect(useUiStore.getState().prefs.chartPeriodTemplates.minute?.style).toBe("line");
    expect(undoChartSettings({ kind: "open" })).toBe(false);

    const toast = useSelectionStore.getState().toasts.at(-1)!;
    expect(toast.text).toBe("분봉 차트 2개에 적용했습니다");
    expect(toast.tone).toBe("success");
    expect(toast.undo?.available()).toBe(true);

    toast.undo!.run();
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.style).toBe("bar");
    expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toBeUndefined();
    expect(toast.undo?.available()).toBe(false);

    toast.undo!.run();
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.style).toBe("bar");
  } finally {
    stop();
  }
});

test("레이아웃이 바뀌면 모두 적용 되돌리기는 비활성화된다", () => {
  useLayoutStore.getState().setStyle(CELL, "area");
  applyPeriodSettingsToAllWithUndo(CELL);
  const toast = useSelectionStore.getState().toasts.at(-1)!;
  expect(toast.undo?.available()).toBe(true);
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  expect(toast.undo?.available()).toBe(false);
});

test("같은 주기에 모두 적용 후 해당 주기의 이전 Ctrl+Z 이력을 무효화해 구버전 되돌리기를 막는다", () => {
  const stop = watchChartSettings(() => 0);
  try {
    const second = useLayoutStore.getState().addChart(CELL, null)!;
    useLayoutStore.getState().setStyle(CELL, "line");
    useLayoutStore.getState().setStyle(second, "bar");
    applyPeriodSettingsToAllWithUndo(second);
    expect(chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.style).toBe("bar");
    expect(undoChartSettings({ kind: "open" })).toBe(false);
    expect(chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.style).toBe("bar");
  } finally {
    stop();
  }
});

test("지표만 같은 주기에 모두 적용은 전용 토스트와 1클릭 되돌리기를 제공하고 다른 차트의 표시 설정은 유지한다", () => {
  const stop = watchChartSettings(() => 0);
  try {
    const second = useLayoutStore.getState().addChart(CELL, null)!;
    useLayoutStore.getState().setPeriod(CELL, "3m");
    useLayoutStore.getState().setPeriod(second, "15m");
    useLayoutStore.getState().setStyle(CELL, "line");
    useLayoutStore.getState().setStyle(second, "bar");
    const maId = useLayoutStore.getState().addIndicator(CELL, { kind: "ma", method: "sma", period: 20 }, { colors: ["ind-2"], width: 2 })!;
    const secondBeforeIndicators = structuredClone(chartWindow(useLayoutStore.getState().layout, second).chartSettings.indicators);
    const secondBeforePanels = structuredClone(chartWindow(useLayoutStore.getState().layout, second).chartSettings.panels);

    const result = applyPeriodSettingsToAllWithUndo(CELL, "indicators")!;
    expect(result.scope).toBe("indicators");
    expect(result.appliedCount).toBe(2);

    const secondAfter = chartWindow(useLayoutStore.getState().layout, second).chartSettings;
    expect(secondAfter.style).toBe("bar");
    expect(secondAfter.indicators.some((i) => i.id === maId)).toBe(true);
    expect(useUiStore.getState().prefs.chartPeriodTemplates.minute?.style).toBe("candle");
    expect(useUiStore.getState().prefs.chartPeriodTemplates.minute?.indicators.some((i) => i.id === maId)).toBe(true);
    expect(undoChartSettings({ kind: "open" })).toBe(false);

    const toast = useSelectionStore.getState().toasts.at(-1)!;
    expect(toast.text).toBe("분봉 차트 2개에 지표를 적용했습니다");
    expect(toast.tone).toBe("success");
    expect(toast.undo?.available()).toBe(true);

    toast.undo!.run();
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.style).toBe("bar");
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.indicators).toEqual(secondBeforeIndicators);
    expect(chartWindow(useLayoutStore.getState().layout, second).chartSettings.panels).toEqual(secondBeforePanels);
    expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toBeUndefined();
    expect(toast.undo?.available()).toBe(false);
    expect(undoChartSettings({ kind: "open" })).toBe(false);
  } finally {
    stop();
  }
});
