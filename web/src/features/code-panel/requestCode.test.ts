// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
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
  expect(await requestCode({ from: "rail", last: null })).toBeNull();
  expect(opened()).toBe(held);
});

it("차트가 없으면 그렇다고 알리고, 로그인 뒤에는 조용히 둔다", async () => {
  useLayoutStore.setState({ layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [] } });
  expect(await requestCode({ from: "login", marker: { kind: "mine", id: "mine-1", onChart: false } })).toBeNull();
  expect(said()).toBeUndefined();
  expect(await requestCode({ from: "screener", indicatorId: null })).toBeNull();
  expect(said()).toBe("차트 창이 있어야 코드 판을 열 수 있습니다");
});
