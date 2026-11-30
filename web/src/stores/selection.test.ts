import { beforeEach, expect, test } from "vitest";
import type { WindowId } from "../layout/kinds";
import { chartWindows, DEFAULT_LAYOUT } from "./layout";
import { useSelectionStore } from "./selection";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = "cell-2" as WindowId;
const DUMMY_ANCHOR = {} as HTMLElement;

beforeEach(() => {
  useSelectionStore.setState({
    activeCell: CELL_1,
    dialog: null,
    chartPop: null,
    chartRightPanels: {},
  });
});

test("openChartRightPanelDetail이 탭과 구역을 indicators로 맞추고 detail을 설정한다", () => {
  const store = useSelectionStore.getState();
  store.openChartRightPanel(CELL_1, "settings", "compare");
  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: "period" });

  const panel = useSelectionStore.getState().chartRightPanels[CELL_1];
  expect(panel).toMatchObject({
    tab: "indicators",
    addSection: "indicators",
    detail: { kind: "rsi", indicatorId: "rsi-1", field: "period" },
  });
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);
});

test("openChartRightPanelDetail은 같은 칸·같은 지표의 지표 말풍선만 닫고 다른 지표 말풍선은 남긴다", () => {
  const store = useSelectionStore.getState();
  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "rsi-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toBeNull();

  store.openChartPop({ kind: "indicator", cellId: CELL_1, indicatorId: "ma-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toMatchObject({ kind: "indicator", cellId: CELL_1, indicatorId: "ma-1" });

  store.openChartPop({ kind: "indicator", cellId: CELL_2, indicatorId: "rsi-1", field: null, anchor: DUMMY_ANCHOR });
  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartPop).toMatchObject({ kind: "indicator", cellId: CELL_2, indicatorId: "rsi-1" });
});

test("openChartRightPanel·toggleChartRightPanel·closeChartRightPanel 뒤 detail이 남지 않는다", () => {
  const store = useSelectionStore.getState();
  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]?.detail).not.toBeNull();

  store.openChartRightPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]?.detail).toBeNull();

  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  store.toggleChartRightPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toBeUndefined();
  store.toggleChartRightPanel(CELL_1, "indicators");
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]?.detail).toBeNull();

  store.openChartRightPanelDetail(CELL_1, { kind: "rsi", indicatorId: "rsi-1", field: null });
  store.closeChartRightPanel(CELL_1);
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toBeUndefined();
});

test("범례로 연 우측 패널은 entry=legend와 returnFocus를 유지하고 다른 범례 전환·목록 복귀·팝오버 정리를 처리한다", () => {
  const store = useSelectionStore.getState();
  const anchorA = { id: "a" } as unknown as HTMLElement;
  const anchorB = { id: "b" } as unknown as HTMLElement;

  store.openChartPop({ kind: "add", cellId: CELL_1, section: "indicators", anchor: DUMMY_ANCHOR });
  store.openChartRightPanelDetail(
    CELL_1,
    { kind: "rsi", indicatorId: "rsi-1", field: null },
    { fromLegend: true, returnFocus: anchorA },
  );
  expect(useSelectionStore.getState().chartPop).toBeNull();
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toMatchObject({
    entry: "legend",
    returnFocus: anchorA,
    detail: { kind: "rsi", indicatorId: "rsi-1", field: null },
  });

  store.openChartRightPanelDetail(
    CELL_1,
    { kind: "macd", indicatorId: "macd-1", field: "fast" },
    { fromLegend: true, returnFocus: anchorB },
  );
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toMatchObject({
    entry: "legend",
    returnFocus: anchorB,
    detail: { kind: "macd", indicatorId: "macd-1", field: "fast" },
  });

  store.closeChartRightPanelDetail(CELL_1, true);
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toMatchObject({
    entry: "panel",
    returnFocus: null,
    detail: null,
  });

  store.openChartRightPanelDetail(
    CELL_1,
    { kind: "rsi", indicatorId: "rsi-1", field: null },
    { fromLegend: true, returnFocus: anchorA },
  );
  expect(useSelectionStore.getState().chartRightPanels[CELL_1]).toMatchObject({
    entry: "panel",
    returnFocus: null,
  });
});
