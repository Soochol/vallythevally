// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useCodePanel } from "../../stores/codePanel";
import { chartWindows, DEFAULT_LAYOUT } from "../../stores/layout";
import { useLayoutMenuPresentation } from "../layouts/presentation";
import type { PageId } from "../page-rail/pages";
import { useCloseCodeAway } from "./useCloseCodeAway";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const open = () => act(() => useCodePanel.getState().openCode({ kind: "new", chart: CELL, beside: CELL }));
const overview = (kind: "menu" | "closed") => act(() => useLayoutMenuPresentation.setState({ surface: kind === "menu" ? { kind, naming: null } : { kind } }));
const isOpen = () => useCodePanel.getState().target !== null;
const mount = () => renderHook((page: PageId) => useCloseCodeAway(page), { initialProps: "workspace" as PageId });

afterEach(cleanup);

beforeEach(() => {
  useCodePanel.setState({ target: null, resume: false });
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" } });
});

it("작업 화면을 떠나면 판을 닫는다", () => {
  const view = mount();
  open();
  expect(isOpen()).toBe(true);
  view.rerender("market");
  expect(isOpen()).toBe(false);
});

it("전략 코드 판은 백테스트에 있는 동안 열려 있고 떠나면 닫는다", () => {
  const view = mount();
  view.rerender("backtest");
  act(() => useCodePanel.getState().openCode({ kind: "strategy" }));
  expect(isOpen()).toBe(true);
  view.rerender("workspace");
  expect(isOpen()).toBe(false);
});

it("작업 화면을 펼치면 판을 닫는다", () => {
  mount();
  open();
  overview("menu");
  expect(isOpen()).toBe(false);
});

it("펼친 채로 연 판은 닫지 않고, 다시 펼칠 때 닫는다", () => {
  mount();
  overview("menu");
  open();
  expect(isOpen()).toBe(true);
  overview("closed");
  expect(isOpen()).toBe(true);
  overview("menu");
  expect(isOpen()).toBe(false);
});
