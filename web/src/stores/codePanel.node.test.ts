import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from "vitest";
import type { WindowId } from "../layout/kinds";
import { REOPEN_CODE_KEY, useCodePanel, type CodeTarget } from "./codePanel";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";

const layout = () => structuredClone(DEFAULT_LAYOUT);
const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const open = () => useCodePanel.getState().openCode({ kind: "new", chart: CELL, beside: CELL });
const isOpen = () => useCodePanel.getState().target !== null;

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  useCodePanel.getState().close();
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

it("옆 창이 없어지면 판을 닫는다", () => {
  useCodePanel.getState().openCode({ kind: "new", chart: null, beside: CELL });
  const next = layout();
  useLayoutStore.getState().load({ ...next, windows: next.windows.filter((window) => window.id !== CELL) });
  expect(isOpen()).toBe(false);
});

it("그릴 차트 없이 연 판은 옆 창이 남아 있으면 열린 채다", () => {
  const beside = layout().windows.find((window) => window.kind !== "chart")!.id;
  useCodePanel.getState().openCode({ kind: "new", chart: null, beside });
  const next = layout();
  useLayoutStore.getState().load({ ...next, windows: next.windows.filter((window) => window.kind !== "chart") });
  expect(isOpen()).toBe(true);
});

it("전략 코드 판은 차트 배치가 바뀌어도 닫지 않는다", () => {
  useCodePanel.getState().openCode({ kind: "strategy" });
  useLayoutStore.getState().load({ ...layout(), id: "other", windows: [] });
  expect(isOpen()).toBe(true);
});

it("전략 코드 판을 여닫아도 로그인 뒤에 다시 열 지표 코드는 남는다", () => {
  const session = new Map([[REOPEN_CODE_KEY, "kept"]]);
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => session.get(key) ?? null, removeItem: (key: string) => void session.delete(key) });
  useCodePanel.setState({ target: null, resume: true });
  useCodePanel.getState().openCode({ kind: "strategy" });
  useCodePanel.getState().close();
  expect(useCodePanel.getState().resume).toBe(true);
  expect(session.get(REOPEN_CODE_KEY)).toBe("kept");
  open();
  useCodePanel.getState().close();
  expect(useCodePanel.getState().resume).toBe(false);
  expect(session.has(REOPEN_CODE_KEY)).toBe(false);
});

it("기본 지표는 그릴 차트 없이 열 수 없다", () => {
  expectTypeOf<Extract<CodeTarget, { kind: "builtin" }>["chart"]>().toEqualTypeOf<WindowId>();
});
