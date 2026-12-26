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
    indicatorWindow: null,
    indicatorWindowTab: "indicators",
  });
});

const openedWindow = () => useSelectionStore.getState().indicatorWindow;

test("지표 창은 마지막에 본 탭으로 열리고, 다시 열 때만 초점 번호가 오른다", () => {
  const store = useSelectionStore.getState();
  store.openIndicatorWindow(CELL_1);
  expect(openedWindow()).toEqual({ cellId: CELL_1, tab: "indicators", section: "indicators", focusNonce: 1 });
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);

  store.showIndicatorWindow("indicators", "compare");
  expect(openedWindow()).toEqual({ cellId: CELL_1, tab: "indicators", section: "compare", focusNonce: 1 });

  store.openIndicatorWindow(CELL_1);
  expect(openedWindow()).toMatchObject({ section: "compare", focusNonce: 2 });

  store.showIndicatorWindow("settings");
  store.closeIndicatorWindow();
  expect(openedWindow()).toBeNull();
  store.openIndicatorWindow(CELL_1);
  expect(openedWindow()).toMatchObject({ tab: "settings", section: "indicators" });
});

test("지표 창은 하나뿐이고 같은 차트의 단추를 다시 누르면 닫힌다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();
  store.toggleIndicatorWindow(CELL_1);
  store.toggleIndicatorWindow(CELL_2);
  expect(openedWindow()?.cellId).toBe(CELL_2);
  store.toggleIndicatorWindow(CELL_2);
  expect(openedWindow()).toBeNull();
});

test("지표 창을 열면 떠 있는 카드를 닫고, 카드를 열면 지표 창을 닫는다", () => {
  const store = useSelectionStore.getState();
  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "rsi-1", field: null, anchor: DUMMY_ANCHOR });
  store.openIndicatorWindow(CELL_1);
  expect(useSelectionStore.getState().chartPop).toBeNull();

  store.openChartPop({ kind: "legend", cellId: CELL_1, target: { kind: "name", indicatorId: "rsi-1" } });
  expect(openedWindow()).toBeNull();
});

test("지표 창을 연 차트가 없어지거나 레이아웃이 바뀌면 창이 닫힌다", () => {
  loadTwoCharts();
  useSelectionStore.getState().openIndicatorWindow(CELL_2);
  expect(useLayoutStore.getState().closeWindow(CELL_2)).toBe(true);
  expect(openedWindow()).toBeNull();

  useSelectionStore.getState().openIndicatorWindow(CELL_1);
  useLayoutStore.getState().load({ ...structuredClone(DEFAULT_LAYOUT), id: "other-layout" });
  expect(openedWindow()).toBeNull();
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

test("팝오버·지표 창 열기는 활성 칸을 옮기며 hoveredCell을 비운다", () => {
  loadTwoCharts();
  const store = useSelectionStore.getState();

  store.setHoveredCell(CELL_2);
  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "ma", field: null, anchor: DUMMY_ANCHOR });
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.toggleIndicatorWindow(CELL_1);
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  store.setHoveredCell(CELL_2);
  store.openIndicatorWindow(CELL_1, "settings");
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
