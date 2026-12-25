import { beforeEach, expect, test } from "vitest";
import { windowId } from "../layout/kinds";
import { resetActiveWindow, touchWindow } from "./activeWindow";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { periodTargetCellId, periodTargetChart, useSelectionStore } from "./selection";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-2");
const WATCHLIST = windowId("watchlist");
const DUMMY_ANCHOR = {} as HTMLElement;

beforeEach(() => {
  resetActiveWindow();
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  useSelectionStore.setState({
    activeCell: CELL_1,
    hoveredCell: null,
    dialog: null,
    chartPop: null,
    chartSettingsPanels: {},
  });
});

test("openChartSettingsPanelDetail이 탭과 구역을 indicators로 맞추고 detail을 설정한다", () => {
  const store = useSelectionStore.getState();
  store.openChartSettingsPanel(CELL_1, "settings", "compare");
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: "period" });

  const panel = useSelectionStore.getState().chartSettingsPanels[CELL_1];
  expect(panel).toMatchObject({
    tab: "indicators",
    addSection: "indicators",
    detail: { kind: "rsi", indicatorId: "rsi-1", field: "period" },
  });
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);
});

test("openChartSettingsPanelDetail은 같은 칸·같은 지표의 지표 말풍선만 닫고 다른 지표 말풍선은 남긴다", () => {
  const store = useSelectionStore.getState();
  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "rsi-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toBeNull();

  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "ma-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toMatchObject({ kind: "indicator", cellId: CELL_1, indicatorId: "ma-1" });

  store.openChartPop({ kind: "indicator", cellId: CELL_2, indicatorId: "rsi-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toMatchObject({ kind: "indicator", cellId: CELL_2, indicatorId: "rsi-1" });
});

test("openChartSettingsPanel·toggleChartSettingsPanel·closeChartSettingsPanel 뒤 detail이 남지 않는다", () => {
  const store = useSelectionStore.getState();
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]?.detail).not.toBeNull();

  store.openChartSettingsPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]?.detail).toBeNull();

  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  store.toggleChartSettingsPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toBeUndefined();
  store.toggleChartSettingsPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]?.detail).toBeNull();

  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  store.closeChartSettingsPanel(CELL_1);
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toBeUndefined();
});

test("범례로 연 차트 설정 패널은 entry=legend와 returnFocus를 유지하고 다른 범례 전환·목록 복귀·팝오버 정리를 처리한다", () => {
  const store = useSelectionStore.getState();
  const anchorA = { id: "a" } as unknown as HTMLElement;
  const anchorB = { id: "b" } as unknown as HTMLElement;

  store.openChartPop({ kind: "add", cellId: CELL_1, section: "indicators", anchor: DUMMY_ANCHOR });
  store.openChartSettingsPanelDetail(
    CELL_1,
    { kind: "rsi", indicatorId: "rsi-1", field: null },
    { fromLegend: true, returnFocus: anchorA },
  );
  expect(useSelectionStore.getState().chartPop).toBeNull();
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toMatchObject({
    entry: "legend",
    returnFocus: anchorA,
    detail: { kind: "rsi", indicatorId: "rsi-1", field: null },
  });

  store.openChartSettingsPanelDetail(
    CELL_1,
    { kind: "macd", indicatorId: "macd-1", field: "fast" },
    { fromLegend: true, returnFocus: anchorB },
  );
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toMatchObject({
    entry: "legend",
    returnFocus: anchorB,
    detail: { kind: "macd", indicatorId: "macd-1", field: "fast" },
  });

  store.closeChartSettingsPanelDetail(CELL_1, true);
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toMatchObject({
    entry: "panel",
    returnFocus: null,
    detail: null,
  });

  store.openChartSettingsPanelDetail(
    CELL_1,
    { kind: "rsi", indicatorId: "rsi-1", field: null },
    { fromLegend: true, returnFocus: anchorA },
  );
  expect(useSelectionStore.getState().chartSettingsPanels[CELL_1]).toMatchObject({
    entry: "panel",
    returnFocus: null,
  });
});

function loadTwoCharts() {
  const [first, ...others] = DEFAULT_LAYOUT.windows;
  const secondChart = { ...chartWindows(DEFAULT_LAYOUT)[0]!, id: CELL_2, period: "15m" as const };
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [first!, secondChart, ...others],
  });
}

test("setHoveredCell과 clearHoveredCell은 활성 칸이 아닌 호버 칸만 추적하고 periodTarget은 호버 칸을 우선한다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();

  expect(periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState())).toBe(CELL_1);

  store.setHoveredCell(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  expect(useSelectionStore.getState().hoveredCell).toBe(CELL_2);
  expect(periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState())).toBe(CELL_2);
  expect(periodTargetChart(useLayoutStore.getState().layout, useSelectionStore.getState()).period).toBe("15m");

  store.clearHoveredCell(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBe(CELL_2);

  store.setHoveredCell(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
  expect(periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState())).toBe(CELL_1);

  store.setHoveredCell(CELL_2);
  store.clearHoveredCell(CELL_2);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
});

test("setActiveCell은 같은 활성 칸을 다시 누를 때를 포함해 hoveredCell을 비운다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();

  store.setHoveredCell(CELL_2);
  expect(useSelectionStore.getState().hoveredCell).toBe(CELL_2);

  store.setActiveCell(CELL_1);
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.setActiveCell(CELL_2);
  expect(useSelectionStore.getState().activeCell).toBe(CELL_2);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
});

test("팝오버·차트 설정 패널 열기는 활성 칸을 옮기며 hoveredCell을 비운다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();

  store.setHoveredCell(CELL_2);
  store.openChartPop({ kind: "settings", cellId: CELL_1, anchor: DUMMY_ANCHOR });
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.toggleChartSettingsPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.toggleChartSettingsPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.openChartSettingsPanel(CELL_1, "settings");
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.openChartSettingsPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.closeChartSettingsPanel(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
});

test("비차트 창이나 다른 차트를 터치하거나 호버된 차트가 닫히면 hoveredCell을 비우고 활성 칸으로 폴백한다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();

  store.setHoveredCell(CELL_2);
  touchWindow(CELL_2);
  expect(useSelectionStore.getState().hoveredCell).toBe(CELL_2);

  touchWindow(WATCHLIST);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  touchWindow(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  expect(useLayoutStore.getState().closeWindow(CELL_2)).toBe(true);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
  expect(periodTargetCellId(useLayoutStore.getState().layout, { activeCell: CELL_1, hoveredCell: CELL_2 })).toBe(CELL_1);
});
