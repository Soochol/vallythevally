import { describe, expect, it } from "vitest";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, DEFAULT_LAYOUT } from "../../stores/layout";
import { resolveCode, type CodeRequest, type CodeWorkspace } from "./resolveCode";

const FIRST = "cell-0" as WindowId;
const SECOND = "cell-9" as WindowId;

const ma = (id: string): IndicatorConfig => ({ id, spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } });
const custom = (id: string): IndicatorConfig => ({ id, spec: { kind: "custom", indicatorId: "mine-1", params: {}, definition: null }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } });
const entry = { id: "mine-1", name: "내 선", source: 'plot(close, "종가")', look: { place: null, plots: [] }, revision: 1, definition: null };

function workspace(first: IndicatorConfig[], second: IndicatorConfig[], activeCell: WindowId = SECOND, entries: CodeWorkspace["entries"] = [entry]): CodeWorkspace {
  const chart = structuredClone(chartWindows(DEFAULT_LAYOUT)[0]!);
  const charts = ([[FIRST, first], [SECOND, second]] as const).map(([id, indicators]) => ({ ...structuredClone(chart), id, chartSettings: { ...chart.chartSettings, indicators } }));
  return { charts, activeCell, entries };
}

const none: CodeWorkspace = { charts: [], activeCell: FIRST, entries: [entry] };
const at = (chart: WindowId) => ({ chart, beside: chart });
const rail = (last: Extract<CodeRequest, { from: "rail" }>["last"]): CodeRequest => ({ from: "rail", page: "workspace", last });
const lastMine = rail({ kind: "mine", indicatorId: "mine-1" });
const lastMa = rail({ kind: "builtin", configId: "m5", indicator: "ma" });

describe("옆 막대에서 열기", () => {
  it("보던 코드가 없으면 마지막에 만진 차트에 빈 새 지표를 연다", () => {
    expect(resolveCode(rail(null), workspace([ma("m5")], []))).toEqual({ kind: "new", ...at(SECOND) });
  });

  it("보던 내 지표는 마지막에 만진 차트에 열고, 지운 지표면 새 지표를 연다", () => {
    expect(resolveCode(lastMine, workspace([], []))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: null, ...at(SECOND) });
    expect(resolveCode(lastMine, workspace([], [custom("c1")]))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: "c1", ...at(SECOND) });
    expect(resolveCode(lastMine, workspace([], [], SECOND, []))).toEqual({ kind: "new", ...at(SECOND) });
    expect(resolveCode(lastMine, workspace([], [], SECOND, null))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: null, ...at(SECOND) });
  });

  it("보던 기본 지표는 만진 차트의 같은 지표로 열고, 거기 없으면 보던 차트에서 연다", () => {
    expect(resolveCode(lastMa, workspace([ma("m5")], [ma("other")]))).toEqual({ kind: "builtin", configId: "other", ...at(SECOND) });
    expect(resolveCode(lastMa, workspace([ma("m5")], []))).toEqual({ kind: "builtin", configId: "m5", ...at(FIRST) });
    expect(resolveCode(lastMa, workspace([], []))).toEqual({ kind: "new", ...at(SECOND) });
  });

  it("차트가 없으면 열지 않는다", () => {
    expect(resolveCode(rail(null), none)).toEqual({ refused: "no-chart" });
  });
});

describe("백테스트에서 열기", () => {
  it("옆 막대는 보던 지표가 있어도, 차트가 없어도 전략 코드를 연다", () => {
    expect(resolveCode({ from: "rail", page: "backtest", last: { kind: "mine", indicatorId: "mine-1" } }, none)).toEqual({ kind: "strategy" });
  });

  it("페이지에서 연 전략 코드는 커서를 둘 곳을 함께 넘긴다", () => {
    expect(resolveCode({ from: "backtest" }, none)).toEqual({ kind: "strategy" });
    expect(resolveCode({ from: "backtest", caret: "keep" }, none)).toEqual({ kind: "strategy", caret: "keep" });
    expect(resolveCode({ from: "backtest", caret: { line: 3, col: 5 } }, none)).toEqual({ kind: "strategy", caret: { line: 3, col: 5 } });
  });
});

describe("차트에서 열기", () => {
  const from = (code: Extract<CodeRequest, { from: "chart" }>["code"], chart = FIRST): CodeRequest => ({ from: "chart", chart, code });
  const drawn = workspace([ma("m5"), custom("c1"), custom("c2"), { ...ma("v"), spec: { kind: "volume" } } as IndicatorConfig], []);

  it("누른 지표의 종류대로 그 차트에서 연다", () => {
    expect(resolveCode(from({ configId: "m5" }), drawn)).toEqual({ kind: "builtin", configId: "m5", ...at(FIRST) });
    expect(resolveCode(from({ configId: "c2" }), drawn)).toEqual({ kind: "mine", indicatorId: "mine-1", configId: "c2", ...at(FIRST) });
  });

  it("목록에서 고른 내 지표는 그 차트의 첫 선에 잇고, 새 지표는 비워서 연다", () => {
    expect(resolveCode(from({ indicatorId: "mine-1" }), drawn)).toEqual({ kind: "mine", indicatorId: "mine-1", configId: "c1", ...at(FIRST) });
    expect(resolveCode(from("new"), drawn)).toEqual({ kind: "new", ...at(FIRST) });
  });

  it("없는 지표나 차트 창은 열지 않는다", () => {
    expect(resolveCode(from({ configId: "removed" }), drawn)).toEqual({ refused: "gone" });
    expect(resolveCode(from("new", "cell-5" as WindowId), drawn)).toEqual({ refused: "no-chart" });
  });
});

describe("스크리너에서 열기", () => {
  const span = { line: 1, col: 1, endLine: 1, endCol: 2 };
  const screen = (indicatorId: string | null, reveal?: typeof span): CodeRequest => ({ from: "screener", indicatorId, window: null, reveal });
  const opened = (chart: WindowId, configId: string | null) => ({ kind: "mine", indicatorId: "mine-1", configId, ...at(chart) });

  it("그 지표를 그리는 차트를 고르고, 여럿이면 만진 차트를 고른다", () => {
    expect(resolveCode(screen("mine-1"), workspace([custom("c1")], []))).toEqual(opened(FIRST, "c1"));
    expect(resolveCode(screen("mine-1"), workspace([custom("c1")], [custom("c2")]))).toEqual(opened(SECOND, "c2"));
  });

  it("그리는 차트가 없으면 만진 차트, 그것도 없으면 첫 차트를 고른다", () => {
    expect(resolveCode(screen("mine-1", span), workspace([], []))).toEqual({ ...opened(SECOND, null), reveal: span });
    expect(resolveCode(screen(null), workspace([], [], "cell-5" as WindowId))).toEqual({ kind: "new", ...at(FIRST) });
  });

  it("차트가 없으면 열지 않는다", () => {
    expect(resolveCode(screen(null), none)).toEqual({ refused: "no-chart" });
  });
});

describe("조건검색 창에서 열기", () => {
  const SCREENER = "screener" as WindowId;
  const beside = (indicatorId: string | null, link?: Extract<CodeRequest, { from: "screener" }>["link"]): CodeRequest => ({ from: "screener", indicatorId, window: SCREENER, link });

  it("조건검색 창을 왼쪽에 세우고 그 지표를 그리는 차트의 줄을 잇는다", () => {
    expect(resolveCode(beside("mine-1"), workspace([custom("c1")], []))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: "c1", chart: FIRST, beside: SCREENER });
  });

  it("차트 창이 없어도 연다", () => {
    expect(resolveCode(beside("mine-1"), none)).toEqual({ kind: "mine", indicatorId: "mine-1", configId: null, chart: null, beside: SCREENER });
    expect(resolveCode(beside(null), none)).toEqual({ kind: "new", chart: null, beside: SCREENER });
  });

  it("새 지표는 차트에 잇지 않고, 새 조건 줄이 정한 id로 만든다", () => {
    expect(resolveCode(beside(null, { window: SCREENER, screen: "a", indicatorId: "next", line: null, created: true }), workspace([], []))).toEqual({ kind: "new", chart: null, beside: SCREENER, indicatorId: "next" });
  });
});

describe("로그인 뒤 다시 열기", () => {
  const mine: CodeRequest = { from: "login", marker: { kind: "mine", id: "mine-1", onChart: true } };
  const builtin = (cellId: string): CodeRequest => ({ from: "login", marker: { kind: "builtin", configId: "m5", cellId, draft: "x" } });

  it("내 지표는 그리는 첫 차트, 없으면 만진 차트에 연다", () => {
    expect(resolveCode(mine, workspace([custom("c1")], [custom("c2")]))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: "c1", ...at(FIRST) });
    expect(resolveCode(mine, workspace([], []))).toEqual({ kind: "mine", indicatorId: "mine-1", configId: null, ...at(SECOND) });
  });

  it("기본 지표는 적어 둔 차트가 그 지표를 가지면 거기에, 아니면 가진 첫 차트에 연다", () => {
    const held = { kind: "builtin", configId: "m5", draft: "x" };
    expect(resolveCode(builtin(SECOND), workspace([ma("m5")], [ma("m5")]))).toEqual({ ...held, ...at(SECOND) });
    expect(resolveCode(builtin(SECOND), workspace([ma("m5")], []))).toEqual({ ...held, ...at(FIRST) });
  });

  it("지운 지표나 차트가 없으면 열지 않는다", () => {
    expect(resolveCode(mine, workspace([], [], SECOND, []))).toEqual({ refused: "gone" });
    expect(resolveCode(builtin(FIRST), workspace([], []))).toEqual({ refused: "gone" });
    expect(resolveCode(mine, none)).toEqual({ refused: "no-chart" });
  });
});
