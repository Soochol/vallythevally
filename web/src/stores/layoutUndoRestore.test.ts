import { beforeEach, expect, test } from "vitest";
import { defaultChartSettings } from "../chart/settings";
import { setPlacementMode } from "../features/workspace/canvasCommands";
import { workArea } from "../layout/canvas/geometry";
import { windowId } from "../layout/kinds";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { resetActiveWindow } from "./activeWindow";
import { chartWindow, DEFAULT_LAYOUT, isWindowLocked, linkedWindowSymbol, useLayoutStore, type ChartWindowState, type WindowState } from "./layout";
import { useUiStore } from "./ui";

const state = () => useLayoutStore.getState();
const CHART_A = windowId("cell-0");
const CHART_B = windowId("cell-1");
const ORDER_B = windowId("order");
const NAVER = { code: "035420", name: "NAVER" };

const chart = (id: ChartWindowState["id"], link: ChartWindowState["link"], symbol: string): ChartWindowState => ({
  id,
  link,
  kind: "chart",
  symbol,
  period: "D",
  chartSettings: defaultChartSettings("D", {}),
});

const symbolOf = (id: ChartWindowState["id"]) => linkedWindowSymbol(state().layout, id, CHART_A, state().groupSymbols);
const locked = (id: ChartWindowState["id"]) => {
  const window = state().layout.windows.find((w) => w.id === id);
  return window !== undefined && isWindowLocked(window, state().lockedWindows);
};
const open = (...others: WindowState[]) =>
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart(CHART_A, "a", "005930"), chart(CHART_B, "b", "000660"), { id: ORDER_B, link: "b", kind: "order", venue: "krx" }, ...others],
  });

beforeEach(() => {
  resetActiveWindow();
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useUiStore.getState().setPlacementMode("dock");
  state().setWorkspaceArea({ w: 1400, h: 760 });
  state().setCanvasArea(null);
  open();
});

test("잠근 차트를 닫고 되돌리면 잠금이 남고 다시 하기와 되돌리기를 거쳐도 같다", () => {
  state().toggleWindowLock(CHART_B, CHART_A);
  state().closeWindow(CHART_B);
  expect(state().lockedWindows).not.toContain(CHART_B);
  state().undoArrangement();
  expect(locked(CHART_B)).toBe(true);
  state().redoArrangement();
  expect(state().lockedWindows).not.toContain(CHART_B);
  state().undoArrangement();
  expect(locked(CHART_B)).toBe(true);
});

test("잠근 차트가 든 한 벌을 닫고 되돌리면 잠금이 남는다", () => {
  state().toggleWindowLock(CHART_B, CHART_A);
  expect(state().closeSymbolSet(CHART_B, CHART_A).kind).toBe("closed");
  state().undoArrangement();
  expect(locked(CHART_B)).toBe(true);
  expect(locked(ORDER_B)).toBe(false);
});

test("닫은 뒤에 바꾼 다른 창의 잠금은 되돌리기가 건드리지 않는다", () => {
  state().toggleWindowLock(CHART_A, CHART_A);
  state().closeWindow(CHART_B);
  state().toggleWindowLock(CHART_A, CHART_A);
  state().undoArrangement();
  expect(locked(CHART_A)).toBe(false);
});

test("되돌리기로 사라진 창의 잠금은 같은 id를 받은 새 창에 남지 않는다", () => {
  const added = state().openWindow("trades", undefined, { link: "b" })!;
  state().toggleWindowLock(added, CHART_A);
  expect(locked(added)).toBe(true);
  state().undoArrangement();
  expect(state().openWindow("trades", undefined, { link: "b" })).toBe(added);
  expect(locked(added)).toBe(false);
});

test("차트를 닫고 연동 그룹의 종목을 바꾼 뒤 되돌리면 그 색의 호가주문이 돌아온 차트의 종목을 따른다", () => {
  state().closeWindow(CHART_B);
  state().sendSymbolToLink("b", CHART_A, NAVER);
  expect(symbolOf(ORDER_B)).toBe("035420");
  state().undoArrangement();
  expect(symbolOf(CHART_B)).toBe("000660");
  expect(symbolOf(ORDER_B)).toBe("000660");
});

test("한 벌을 닫고 그 색을 다른 창에 쓴 뒤 되돌리면 그 색의 창이 모두 같은 종목이다", () => {
  const trades = windowId("trades");
  open({ id: trades, link: "a", kind: "trades" });
  expect(state().closeSymbolSet(CHART_B, CHART_A).kind).toBe("closed");
  state().setLink(trades, "b", CHART_A);
  expect(symbolOf(trades)).toBe("005930");
  state().undoArrangement();
  expect([CHART_B, ORDER_B, trades].map(symbolOf)).toEqual(["000660", "000660", "000660"]);
});

test("한 벌을 닫고 그 색을 다른 차트에 쓴 뒤 되돌려도 차트와 호가주문의 종목이 같다", () => {
  const other = windowId("cell-2");
  open(chart(other, null, "035420"));
  expect(state().closeSymbolSet(CHART_B, CHART_A).kind).toBe("closed");
  state().setLink(other, "b", CHART_A);
  state().undoArrangement();
  expect(new Set([CHART_B, ORDER_B, other].map(symbolOf)).size).toBe(1);
});

test("종목이 고정된 차트는 연동 그룹과 다른 자기 종목으로 돌아오고 그 색의 종목을 바꾸지 않는다", () => {
  const other = windowId("cell-2");
  open(chart(other, "b", "000660"));
  state().setWindowSymbol(CHART_B, NAVER);
  expect(locked(CHART_B)).toBe(true);
  state().closeWindow(CHART_B);
  state().undoArrangement();
  expect(chartWindow(state().layout, CHART_B).symbol).toBe("035420");
  expect(symbolOf(other)).toBe("000660");
  expect(symbolOf(ORDER_B)).toBe("000660");
});

test("도킹에서 창을 닫고 캔버스로 바꾼 뒤 되돌리면 돌아온 창이 캔버스에 자리와 크기를 가진다", () => {
  state().closeWindow(CHART_B);
  setPlacementMode("canvas");
  state().setCanvasArea(workArea(1400, 760));
  state().undoArrangement();
  const canvas = state().layout.placement.canvas!;
  expect(canvas.order).toContain(CHART_B);
  expect(canvas.rects[CHART_B]?.w).toBeGreaterThan(0);
  expect(canvas.rects[CHART_B]?.h).toBeGreaterThan(0);
});
