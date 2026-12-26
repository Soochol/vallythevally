import { beforeEach, expect, it } from "vitest";
import { useCustomIndicatorPanel } from "./customIndicatorPanel";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";

const layout = () => structuredClone(DEFAULT_LAYOUT);
const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const open = () => useCustomIndicatorPanel.getState().openCode({ kind: "new", cellId: CELL });
const isOpen = () => useCustomIndicatorPanel.getState().target !== null;

beforeEach(() => {
  useCustomIndicatorPanel.getState().close();
  useLayoutStore.getState().load(layout());
  open();
});

it("같은 레이아웃에서 그 차트가 남아 있으면 판은 열린 채다", () => {
  useLayoutStore.getState().setPeriod(CELL, "W");
  useLayoutStore.getState().load(layout());
  expect(isOpen()).toBe(true);
});

it("다른 레이아웃으로 바꾸면 판을 닫는다", () => {
  useLayoutStore.getState().load({ ...layout(), id: "other" });
  expect(isOpen()).toBe(false);
});

it("고치던 차트 창이 없어지면 판을 닫는다", () => {
  const next = layout();
  useLayoutStore.getState().load({ ...next, windows: next.windows.filter((window) => window.id !== CELL) });
  expect(isOpen()).toBe(false);
});
