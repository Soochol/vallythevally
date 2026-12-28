import { beforeEach, expect, it } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { useCodePanel } from "../../stores/codePanel";
import { useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { requestCode } from "./requestCode";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const opened = () => useCodePanel.getState().target;
const said = () => useSelectionStore.getState().toast?.text;

beforeEach(() => {
  useCodePanel.setState({ target: null, resume: false });
  useCustomIndicators.setState({ status: "ready", entries: [] });
  useSelectionStore.getState().clearToasts();
  useSelectionStore.setState({ activeCell: CELL });
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});

it("차트에서 고른 코드는 누른 즉시 연다", () => {
  void requestCode({ from: "chart", chart: CELL, code: "new" });
  expect(opened()).toEqual({ kind: "new", chart: CELL, beside: CELL });
});

it("열린 판이 있으면 옆 막대 요청은 보던 것을 바꾸지 않는다", async () => {
  await requestCode({ from: "chart", chart: CELL, code: "new" });
  const held = opened();
  expect(await requestCode({ from: "rail", page: "workspace", last: null })).toBeNull();
  expect(opened()).toBe(held);
});

it("백테스트의 요청은 지표를 기다리지 않고 누른 즉시 전략 코드를 연다", () => {
  useCustomIndicators.setState({ status: "loading" });
  void requestCode({ from: "rail", page: "backtest", last: { kind: "mine", indicatorId: "mine-1" } });
  expect(opened()).toEqual({ kind: "strategy" });
  void requestCode({ from: "backtest", caret: "keep" });
  expect(opened()).toEqual({ kind: "strategy", caret: "keep" });
  expect(said()).toBeUndefined();
});

it("조건검색 창에서는 차트 창이 없어도 연다", async () => {
  const beside = "screener" as WindowId;
  useLayoutStore.setState({ layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [{ id: beside, link: null, kind: "screener" }] } });
  await requestCode({ from: "screener", indicatorId: null, window: beside });
  expect(opened()).toEqual({ kind: "new", chart: null, beside });
  expect(said()).toBeUndefined();
});

it("차트가 없으면 그렇다고 알리고, 로그인 뒤에는 조용히 둔다", async () => {
  useLayoutStore.setState({ layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [] } });
  expect(await requestCode({ from: "login", marker: { kind: "mine", id: "mine-1", onChart: false } })).toBeNull();
  expect(said()).toBeUndefined();
  expect(await requestCode({ from: "screener", indicatorId: null, window: null })).toBeNull();
  expect(said()).toBe("차트 창이 있어야 코드 판을 열 수 있습니다");
});
