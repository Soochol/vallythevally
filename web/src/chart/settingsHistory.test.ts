import { beforeEach, expect, test } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../stores/layout";
import { useSelectionStore } from "../stores/selection";
import { asOneSettingsStep, beginSettingsTransaction, clearSettingsHistory, isUndoKey, registerDrawingDepth, SETTINGS_COALESCE_MS, undoChartSettings, watchChartSettings } from "./settingsHistory";
import { normalizeHex } from "../lib/colors";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const style = () => chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.style;
const clock = { now: 0 };
const key = (code: string, extra: Partial<KeyboardEvent> = {}) => ({ code, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...extra });

let stop = () => {};
beforeEach(() => {
  stop();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useSelectionStore.getState().clearToasts();
  clearSettingsHistory();
  clock.now = 0;
  stop = watchChartSettings(() => clock.now);
});

test("차트 설정 변경을 기록해 되돌리고 다시 하며 알린다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(style()).toBe("candle");
  expect(useSelectionStore.getState().toasts.at(-1)?.text).toBe("지표·차트 설정 변경을 되돌렸습니다");
  expect(undoChartSettings({ kind: "open" }, true)).toBe(true);
  expect(style()).toBe("line");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});

test("짧은 간격의 연속 변경은 한 걸음으로, 떨어진 변경은 따로 되돌린다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  clock.now += SETTINGS_COALESCE_MS - 1;
  useLayoutStore.getState().setStyle(CELL, "bar");
  clock.now += SETTINGS_COALESCE_MS;
  useLayoutStore.getState().setStyle(CELL, "area");
  undoChartSettings({ kind: "open" });
  expect(style()).toBe("bar");
  undoChartSettings({ kind: "open" });
  expect(style()).toBe("candle");
});

test("한 걸음으로 묶은 변경은 앞뒤의 빠른 변경과 합쳐지지 않는다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  clock.now += 1;
  asOneSettingsStep(() => useLayoutStore.getState().setStyle(CELL, "bar"));
  clock.now += 1;
  useLayoutStore.getState().setStyle(CELL, "area");
  undoChartSettings({ kind: "open" });
  expect(style()).toBe("bar");
  undoChartSettings({ kind: "open" });
  expect(style()).toBe("line");
  undoChartSettings({ kind: "open" });
  expect(style()).toBe("candle");
});

test("되돌린 뒤 새로 바꾸면 다시 하기는 사라진다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  undoChartSettings({ kind: "open" });
  clock.now += SETTINGS_COALESCE_MS;
  useLayoutStore.getState().setStyle(CELL, "bar");
  expect(undoChartSettings({ kind: "open" }, true)).toBe(false);
  expect(style()).toBe("bar");
});

test("그 뒤에 드로잉이 더 그려졌으면 차트 초점의 되돌리기를 드로잉에 넘긴다", () => {
  let depth = 0;
  const release = registerDrawingDepth(CELL, () => depth);
  useLayoutStore.getState().setStyle(CELL, "line");
  depth = 1;
  expect(undoChartSettings({ kind: "chart", cellId: CELL })).toBe(false);
  expect(style()).toBe("line");
  depth = 0;
  expect(undoChartSettings({ kind: "chart", cellId: CELL })).toBe(true);
  expect(style()).toBe("candle");
  release();
});

test("레이아웃을 새로 열면 기록을 비운다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});

test("Ctrl+Z는 되돌리기, Ctrl+Shift+Z와 Ctrl+Y는 다시 하기다", () => {
  expect(isUndoKey(key("KeyZ"))).toBe("undo");
  expect(isUndoKey(key("KeyZ", { shiftKey: true }))).toBe("redo");
  expect(isUndoKey(key("KeyY"))).toBe("redo");
  expect(isUndoKey(key("KeyZ", { ctrlKey: false, metaKey: true }))).toBe("undo");
  expect(isUndoKey(key("KeyZ", { altKey: true }))).toBeNull();
  expect(isUndoKey(key("KeyZ", { ctrlKey: false }))).toBeNull();
});

test("주기 전환은 설정 변경 이력을 쌓지 않으며 다른 주기에서 이전 주기 되돌리기가 덮어쓰지 않는다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  useLayoutStore.getState().setPeriod(CELL, "5m");
  expect(style()).toBe("candle");
  expect(undoChartSettings({ kind: "open" })).toBe(false);
  expect(style()).toBe("candle");
  useLayoutStore.getState().setPeriod(CELL, "D");
  expect(style()).toBe("line");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(style()).toBe("candle");
});

test("다른 주기에서 편집한 뒤 원래 주기로 돌아와도 원래 주기 되돌리기가 막히지 않고 비교 종목 되돌리기는 주기 전환 뒤에도 동작한다", () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  clock.now += SETTINGS_COALESCE_MS;
  useLayoutStore.getState().setPeriod(CELL, "5m");
  useLayoutStore.getState().setStyle(CELL, "bar");
  clock.now += SETTINGS_COALESCE_MS;
  useLayoutStore.getState().setPeriod(CELL, "D");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(style()).toBe("candle");

  useLayoutStore.getState().setPeriod(CELL, "5m");
  expect(style()).toBe("bar");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(style()).toBe("candle");

  useLayoutStore.getState().setPeriod(CELL, "D");
  useLayoutStore.getState().addCompare(CELL, "000660");
  useLayoutStore.getState().setPeriod(CELL, "5m");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.compare).toEqual([]);

  clock.now += SETTINGS_COALESCE_MS;
  useLayoutStore.getState().setPeriod(CELL, "D");
  useLayoutStore.getState().setShowOhlcChange(CELL, false);
  useLayoutStore.getState().setPeriod(CELL, "W");
  expect(chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.showOhlcChange).toBe(false);
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.showOhlcChange).toBe(true);
  expect(undoChartSettings({ kind: "open" }, true)).toBe(true);
  expect(chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.showOhlcChange).toBe(false);
});

test("당일·전일 가격선 직접 색 미리보기 트랜잭션은 700ms를 넘겨도 확정 시 단일 이력, 취소 시 0건을 남긴다", () => {
  const store = useLayoutStore.getState();
  store.setPeriod(CELL, "5m");
  const current = () => chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings.dayLevels;
  const setHighColor = (color: typeof current extends () => infer S ? S extends { lines: { todayHigh: { color: infer C } } } ? C : never : never) => {
    const dl = current();
    useLayoutStore.getState().setDayLevels(CELL, {
      ...dl,
      lines: { ...dl.lines, todayHigh: { ...dl.lines.todayHigh, color } },
    });
  };

  const cancelTx = beginSettingsTransaction();
  setHighColor(normalizeHex("#112233")!);
  clock.now += SETTINGS_COALESCE_MS + 100;
  setHighColor(normalizeHex("#445566")!);
  setHighColor("pal-gray-6");
  cancelTx.settle("cancel");
  cancelTx.flush();
  expect(undoChartSettings({ kind: "open" })).toBe(false);

  const commitTx = beginSettingsTransaction();
  setHighColor(normalizeHex("#112233")!);
  clock.now += SETTINGS_COALESCE_MS + 100;
  setHighColor(normalizeHex("#AA33CC")!);
  commitTx.settle("commit");
  commitTx.flush();
  expect(current().lines.todayHigh.color).toBe("#AA33CC");
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(current().lines.todayHigh.color).toBe("pal-gray-6");
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});

test.each([["현재가 선", "priceLine", "setPriceLine", "pal-gray-5"], ["내 평단 선", "averageLine", "setAverageLine", "pal-yellow-strong"]] as const)("%s 직접 색 미리보기는 확정하면 이력 하나, 취소하면 0건을 남긴다", (_name, line, setter, first) => {
  const priceLine = () => chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === CELL)!.chartSettings[line];
  const setColor = (color: ReturnType<typeof priceLine>["color"]) => useLayoutStore.getState()[setter](CELL, { ...priceLine(), color });
  const preview = () => {
    setColor(normalizeHex("#112233")!);
    clock.now += SETTINGS_COALESCE_MS + 100;
    setColor(normalizeHex("#445566")!);
  };

  const cancelTx = beginSettingsTransaction();
  preview();
  setColor(first);
  cancelTx.settle("cancel");
  cancelTx.flush();
  expect(undoChartSettings({ kind: "open" })).toBe(false);

  const commitTx = beginSettingsTransaction();
  preview();
  commitTx.settle("commit");
  commitTx.flush();
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(priceLine().color).toBe(first);
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});
