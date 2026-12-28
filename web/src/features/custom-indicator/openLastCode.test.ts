// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { keepLastCode } from "../../persist/lastCode";
import { useCodePanel } from "../../stores/codePanel";
import { useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { openLastCode } from "./openLastCode";

const ma = (id: string): IndicatorConfig => ({ id, spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } });
const entry = { id: "mine-1", name: "내 선", source: 'plot(close, "종가")', look: { place: null, plots: [] }, revision: 1, definition: null };
const opened = () => useCodePanel.getState().target;

function charts(first: IndicatorConfig[], second: IndicatorConfig[], active: string): void {
  const layout = structuredClone(DEFAULT_LAYOUT);
  const chart = chartWindows(layout)[0]!;
  chart.id = "cell-0" as WindowId;
  chart.chartSettings.indicators = first;
  const other = structuredClone(chart);
  other.id = "cell-9" as WindowId;
  other.chartSettings.indicators = second;
  layout.windows = [chart, other];
  useLayoutStore.setState({ layout });
  useSelectionStore.setState({ activeCell: active as WindowId });
}

beforeEach(() => {
  localStorage.clear();
  useCodePanel.setState({ target: null, resume: false });
  useCustomIndicators.setState({ status: "ready", entries: [entry] });
});

it("보던 코드가 없으면 마지막에 만진 차트에 빈 새 지표를 연다", async () => {
  charts([ma("m5")], [], "cell-9");
  await openLastCode();
  expect(opened()).toEqual({ kind: "new", chart: "cell-9", beside: "cell-9" });
});

it("보던 내 지표는 마지막에 만진 차트에 열고, 지운 지표면 새 지표를 연다", async () => {
  charts([], [], "cell-9");
  keepLastCode({ kind: "mine", indicatorId: "mine-1" });
  await openLastCode();
  expect(opened()).toEqual({ kind: "mine", indicatorId: "mine-1", configId: null, chart: "cell-9", beside: "cell-9" });
  useCodePanel.setState({ target: null });
  useCustomIndicators.setState({ entries: [] });
  await openLastCode();
  expect(opened()).toEqual({ kind: "new", chart: "cell-9", beside: "cell-9" });
});

it("보던 기본 지표는 만진 차트의 같은 지표로 열고, 거기 없으면 보던 차트에서 연다", async () => {
  keepLastCode({ kind: "builtin", configId: "m5", indicator: "ma" });
  charts([ma("m5")], [ma("other")], "cell-9");
  await openLastCode();
  expect(opened()).toEqual({ kind: "builtin", configId: "other", chart: "cell-9", beside: "cell-9" });
  useCodePanel.setState({ target: null });
  charts([ma("m5")], [], "cell-9");
  await openLastCode();
  expect(opened()).toEqual({ kind: "builtin", configId: "m5", chart: "cell-0", beside: "cell-0" });
});
