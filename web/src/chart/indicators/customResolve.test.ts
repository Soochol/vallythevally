import { expect, test } from "vitest";
import { type ChartSettings, type IndicatorConfig, parseChartSettings, SAVED_CHART_BASE_SETTINGS } from "../settings";
import { customOutputs, customParams, customTitle, savedPlotDash, type CustomDefinition, type CustomSpec } from "./custom";
import { type CustomLibraryItem, resolveCustomIndicators } from "./customResolve";
import { customPlacement, customStyle } from "./customStyle";
import { chartIndicators, chartPanels } from "./shown";

const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };

const definition = (labels: readonly string[]): CustomDefinition => ({
  name: "내 힘",
  source: "",
  params: [{ id: 0, name: "n", label: "기간", value: 20, low: 2, high: 200, step: null, at: SPAN }],
  plots: labels.map((label) => ({ label, shift: 0, ownScale: false, scale: "other", tone: "none", view: "line", colored: false, at: SPAN })),
  marks: [],
  fills: [],
  paints: [],
  numbers: [],
  symbols: [],
  alerts: [],
  series: ["close"],
  frames: [],
  place: "own",
  cloud: null, choices: [], unscreenable: null, dayOnly: null,
});

const config = (id: string, params: Record<string, number>, color: "ind-2" | "ind-3", indicatorId = "doc"): IndicatorConfig => ({
  id,
  spec: { kind: "custom", indicatorId, params, definition: null },
  panel: "p",
  visible: true,
  style: { colors: [], width: 1, plots: { 힘: { color, width: 3 } } },
});

const resolvedOf = (configs: readonly IndicatorConfig[], library: readonly CustomLibraryItem[]) =>
  resolveCustomIndicators(configs, library).map(({ spec, style }) => spec.kind === "custom" && ({ lines: spec.definition?.plots.map((plot) => plot.label), params: spec.params, colors: style.colors.slice(0, 1) }));

test("코드를 고치면 같은 지표를 쓰는 두 차트가 함께 바뀌고, 숫자와 색은 차트마다 따로다", () => {
  const first = [config("a", { n: 5 }, "ind-2")];
  const second = [config("b", { n: 60 }, "ind-3")];
  const before: CustomLibraryItem[] = [{ id: "doc", definition: definition(["힘"]) }];
  const after: CustomLibraryItem[] = [{ id: "doc", definition: definition(["힘", "신호"]) }];

  expect(resolvedOf(first, before)).toEqual([{ lines: ["힘"], params: { n: 5 }, colors: ["ind-2"] }]);
  expect(resolvedOf(first, after)).toEqual([{ lines: ["힘", "신호"], params: { n: 5 }, colors: ["ind-2"] }]);
  expect(resolvedOf(second, after)).toEqual([{ lines: ["힘", "신호"], params: { n: 60 }, colors: ["ind-3"] }]);
});

test("보관함에 없는 지표를 쓰는 저장된 차트는 열리고, 그리지 않고 빈 패널도 만들지 않으며 설정은 남는다", () => {
  const saved: ChartSettings = { ...SAVED_CHART_BASE_SETTINGS, indicators: [config("a", { n: 5 }, "ind-2", "gone")], panels: [{ id: "p", stretch: 0.25 }] };
  const opened = parseChartSettings(JSON.parse(JSON.stringify(saved)));

  expect(opened.indicators).toEqual(saved.indicators);
  expect(chartIndicators(opened, "D", true, [])).toEqual([]);
  expect(chartPanels(opened, "D", true, [])).toEqual([]);
  expect(chartIndicators(opened, "D", true, [{ id: "gone", definition: null }])).toEqual([]);
  expect(chartIndicators(opened, "D", true, [{ id: "gone", definition: definition(["힘"]) }]).map((c) => c.id)).toEqual(["a"]);
  expect(chartPanels(opened, "D", true, [{ id: "gone", definition: definition(["힘"]) }]).map((p) => p.id)).toEqual(["p"]);
});

const spec = (name: string, params: Record<string, number>): CustomSpec => ({
  kind: "custom",
  indicatorId: "doc",
  params,
  definition: { ...definition(["힘"]), params: [{ id: 0, name, label: null, value: 20, low: 5, high: 120, step: null, at: SPAN }] },
});

test.each(["constructor", "toString", "__proto__"])("조절값 이름이 %s여도 고르지 않았으면 처음 값이다", (name) => {
  expect(customTitle(spec(name, {}))).toBe("내 힘 20");
});

test("저장된 숫자가 새 범위나 간격에 맞지 않으면 맞춘 값을 쓴다", () => {
  expect([7.5, 500, 1].map((n) => customParams(spec("n", { n }))[0]!.value)).toEqual([8, 120, 5]);
});

test("선 이름이 __proto__여도 고른 색과 굵기가 남는다", () => {
  const style = customStyle(definition(["__proto__"]), { place: null, plots: [{ label: "__proto__", color: "ind-3", width: 2, view: null }] }, []);
  expect(JSON.stringify(style.plots)).toBe('{"__proto__":{"color":"ind-3","width":2}}');
});

test("1에서 5 사이의 소수 굵기는 그대로 저장하고 다시 읽는다", () => {
  const style = customStyle(definition(["힘"]), { place: null, plots: [{ label: "힘", color: "ind-3", width: 1.6, view: null }] }, []);
  expect(style.plots).toEqual({ 힘: { color: "ind-3", width: 1.6 } });
  const saved: ChartSettings = { ...SAVED_CHART_BASE_SETTINGS, indicators: [{ ...config("a", {}, "ind-2"), style }], panels: [{ id: "p", stretch: 0.25 }] };
  expect(parseChartSettings(JSON.parse(JSON.stringify(saved))).indicators[0]?.style.plots).toEqual(style.plots);
});

test("표시만 있는 지표는 패널을 만들지 않고, 표시·채움과 색 조건 선은 고르지 않은 색을 채워 넣지 않는다", () => {
  const signals: CustomDefinition = { ...definition(["선"]), marks: [{ label: "돌파", side: "above", at: SPAN }], fills: [{ label: "구름", scale: "price", at: SPAN }] };
  const colored = { ...signals, plots: signals.plots.map((plot) => ({ ...plot, colored: true })) };
  const look: Parameters<typeof customStyle>[1] = { place: null, plots: [{ label: "돌파", color: "ind-3", width: null, view: null, dashed: false }, { label: "구름", color: null, width: null, view: "hidden", dashed: false }] };

  expect(customStyle(colored, look, []).plots).toEqual({ 선: {}, 돌파: { color: "ind-3" }, 구름: { view: "hidden" } });
  expect(customPlacement({ ...signals, plots: [], fills: [] }, look)).toBe("price");
  expect(customPlacement({ ...signals, plots: [] }, look)).toBe("panel");
});

test("배경색·봉 색·숫자도 이름으로 고른 색과 숨김을 읽고, 옛 저장값에 없으면 처음 색을 쓰며, 이것만 있는 지표는 봉 위에 그린다", () => {
  const painted: CustomDefinition = {
    ...definition([]),
    paints: [{ label: "구간", kind: "background", at: SPAN }, { label: "급증", kind: "bar_color", at: SPAN }],
    numbers: [{ label: "값", side: "above", at: SPAN }],
  };
  const look: Parameters<typeof customStyle>[1] = { place: null, plots: [{ label: "구간", color: "ind-3", width: null, view: null }, { label: "값", color: null, width: null, view: "hidden" }] };

  expect(customStyle(painted, look, []).plots).toEqual({ 구간: { color: "ind-3" }, 급증: {}, 값: { view: "hidden" } });
  expect(customStyle(painted, { place: null, plots: [] }, []).plots).toEqual({ 구간: {}, 급증: {}, 값: {} });
  expect(customPlacement(painted, { place: null, plots: [] })).toBe("price");
});

test("엔진 결과 열은 선·색·표시·채움 뒤에 칠한 곳과 숫자의 값·조건 순서로 센다", () => {
  const all: CustomDefinition = {
    ...definition(["선"]),
    marks: [{ label: "돌파", side: "above", at: SPAN }],
    fills: [{ label: "구름", scale: "price", at: SPAN }],
    paints: [{ label: "구간", kind: "background", at: SPAN }, { label: "급증", kind: "bar_color", at: SPAN }],
    numbers: [{ label: "값", side: "above", at: SPAN }, { label: "폭", side: "below", at: SPAN }],
  };
  const colored = { ...all, plots: all.plots.map((plot) => ({ ...plot, colored: true })) };

  expect(customOutputs(colored).map(({ id, column, color }) => [id, column, color])).toEqual([
    ["plot:선", 0, 1],
    ["mark:돌파", 2, null],
    ["fill:구름:a", 3, null],
    ["fill:구름:b", 4, null],
    ["background:구간", 5, null],
    ["bar_color:급증", 6, null],
    ["number:값", 7, 8],
    ["number:폭", 9, 10],
  ]);
});

test("저장한 선 모양은 새 이름을 먼저 읽고, 예전 점선 표시는 파선으로 읽는다", () => {
  expect(savedPlotDash({ dash: "dotted", dashed: true })).toBe("dotted");
  expect(savedPlotDash({ dashed: true })).toBe("dashed");
  expect(savedPlotDash({ dash: "solid", dashed: true })).toBeUndefined();
  expect(savedPlotDash({ dashed: false })).toBeUndefined();
  expect(savedPlotDash()).toBeUndefined();
});
