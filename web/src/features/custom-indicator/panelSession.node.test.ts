import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ICHIMOKU_STYLE, ichimokuStyleOf, type IndicatorConfig } from "../../chart/settings";
import { toWireWindow } from "../../persist/windowStates";
import { readLocalCustomIndicators, resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import { ensureCustomIndicators, saveEntry, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import initScript, * as script from "../../wasm/script/script.js";
import { openPanelSession, type PanelSession } from "./panelSession";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const cell = () => chartWindows(useLayoutStore.getState().layout)[0]!;
const lines = () => cell().chartSettings.indicators;
const kinds = () => lines().map((config) => config.spec.kind);
const names = () => useCustomIndicators.getState().entries.map((entry) => entry.name);
const analyze = (source: string) => script.analyzeIndicator(source);
const labels = (source: string) => {
  const read = analyze(source);
  return read.ok ? read.indicator.plots.map((plot) => plot.label) : null;
};
const ma = (id: string, period: number, visible = true): IndicatorConfig => ({ id, spec: { kind: "ma", method: "sma", period }, panel: "price", visible, style: { colors: ["ind-1"], width: 1 } });
const write = (session: PanelSession, source: string) => session.edit({ type: "source", source, labels: labels(source) });
const persisted = () => (toWireWindow(cell()) as unknown as { chartSettings: { indicators: IndicatorConfig[] } }).chartSettings.indicators.map((config) => config.spec.kind);

function opened(target: Parameters<typeof openPanelSession>[0]): PanelSession {
  const result = openPanelSession(target, analyze, () => {});
  if (!("session" in result)) throw new Error(result.refused);
  return result.session;
}

function arrange(indicators: IndicatorConfig[]) {
  const layout = structuredClone(DEFAULT_LAYOUT);
  chartWindows(layout)[0]!.chartSettings.indicators = indicators;
  chartWindows(layout)[0]!.chartSettings.panels = [];
  chartWindows(layout)[0]!.period = "D";
  useLayoutStore.getState().load(layout);
}

beforeAll(async () => {
  await initScript({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

beforeEach(async () => {
  const held = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
    clear: () => held.clear(),
  });
  usePersistStore.setState({ phase: { kind: "visitor" } });
  resetCustomIndicators();
  arrange([ma("m5", 5), ma("m20", 20)]);
  await ensureCustomIndicators();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  usePersistStore.setState({ phase: { kind: "restoring" } });
  resetCustomIndicators();
});

describe("기본 지표의 복사본", () => {
  it("봉 주기를 바꾼 뒤 되돌려도 복사본을 넣은 봉 주기의 차트가 원본으로 돌아간다", async () => {
    const session = opened({ kind: "builtin", configId: "m5", cellId: CELL });
    write(session, 'plot(sma(close, 7), "5")');
    expect(kinds()).toEqual(["custom"]);
    useLayoutStore.getState().setPeriod(CELL, "5m");
    session.undo();
    await vi.waitFor(() => expect(names()).toEqual([]));
    useLayoutStore.getState().setPeriod(CELL, "D");
    expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
  });

  it("원본을 되살리지 못하면 복사본 문서를 지우지 않는다", async () => {
    const session = opened({ kind: "builtin", configId: "m5", cellId: CELL });
    write(session, 'plot(sma(close, 7), "5")');
    await vi.waitFor(() => expect(names()).toEqual(["내 이동평균"]));
    useLayoutStore.getState().removeIndicator(CELL, lines()[0]!.id);
    session.undo();
    await new Promise((done) => setTimeout(done, 0));
    expect(names()).toEqual(["내 이동평균"]);
  });

  it("한 번의 조작으로 코드와 선 모양이 함께 바뀌면 되돌리기 한 번으로 원본이다", () => {
    const session = opened({ kind: "builtin", configId: "m5", cellId: CELL });
    write(session, 'plot(sma(close, 6), "6")\nplot(sma(close, 20), "20")');
    session.edit({ type: "look", label: "6", patch: { color: "ind-1", width: 1, view: "line" } });
    session.undo();
    expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
  });

  it("이동평균이 16개를 넘으면 누른 선을 포함한 16개만 코드로 만들고 나머지는 그대로 둔다", () => {
    arrange(Array.from({ length: 18 }, (_, i) => ma(`m${i}`, i + 2)));
    const session = opened({ kind: "builtin", configId: "m17", cellId: CELL });
    const source = session.snapshot().panel.source;
    expect(labels(source)).toHaveLength(16);
    expect(source).toContain("sma(close, 19)");
    write(session, `# 고침\n${source}`);
    expect(lines().filter((config) => config.spec.kind === "ma").map((config) => config.id)).toEqual(["m15", "m16"]);
    expect(kinds().filter((kind) => kind === "custom")).toHaveLength(1);
  });

  it("구름을 끈 일목균형표를 고쳐도 구름은 꺼진 채다", () => {
    arrange([{ id: "ichi", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: [], width: 1, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showCloud: false } } }]);
    const session = opened({ kind: "builtin", configId: "ichi", cellId: CELL });
    write(session, `# 고침\n${session.snapshot().panel.source}`);
    expect(ichimokuStyleOf(lines()[0]!.style).showCloud).toBe(false);
  });

  it.each([
    ["거래량", { id: "v", spec: { kind: "volume", maPeriod: null }, panel: "own", visible: true, style: { colors: [], width: 1, barOpacity: 0.7 } }, 0.7],
    ["MACD 히스토그램", { id: "v", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "own", visible: true, style: { colors: [], width: 1 } }, 0.32],
  ] as const)("%s 막대의 진하기는 복사본에서도 같다", (_name, config, opacity) => {
    arrange([structuredClone(config) as unknown as IndicatorConfig]);
    const session = opened({ kind: "builtin", configId: "v", cellId: CELL });
    write(session, `# 고침\n${session.snapshot().panel.source}`);
    expect(lines()[0]!.style.barOpacity).toBe(opacity);
  });

  it("켜진 이동평균이 없고 숨긴 것만 있으면 숨긴 이동평균으로 연다", () => {
    arrange([ma("m33", 33, false), ma("m44", 44, false)]);
    const session = opened({ kind: "builtin", configId: "m33", cellId: CELL });
    expect(session.snapshot().panel.source).toBe('plot(sma(close, 33), "33")\nplot(sma(close, 44), "44")');
  });
});

it("코드의 처음 값을 고쳤다가 되돌리면 그 차트에서 고른 숫자도 돌아온다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: 'n = param(20, 5, 120)\nplot(sma(close, n), "평균")', look: { place: null, plots: [] } });
  const configId = useLayoutStore.getState().addIndicator(CELL, { kind: "custom", indicatorId: "mine", params: { n: 50 }, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  const session = opened({ kind: "mine", indicatorId: "mine", configId, cellId: CELL });
  write(session, 'n = param(30, 5, 120)\nplot(sma(close, n), "평균")');
  session.undo();
  expect(lines().find((config) => config.id === configId)!.spec).toMatchObject({ params: { n: 50 } });
});

it("이름 끝의 공백은 저장하는 이름에 남지 않는다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: 'plot(close, "값")', look: { place: null, plots: [] } });
  const session = opened({ kind: "mine", indicatorId: "mine", configId: null, cellId: CELL });
  session.edit({ type: "name", name: "내 평균 " });
  session.end();
  await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["내 평균"]));
  expect(names()).toEqual(["내 평균"]);
});

describe("새 지표", () => {
  it("고치기 전에는 차트에 그리기만 하고 지표도 차트의 선도 저장하지 않는다", async () => {
    opened({ kind: "new", cellId: CELL });
    await vi.waitFor(() => expect(names()).toEqual(["새 지표"]));
    expect(kinds()).toEqual(["ma", "ma", "custom"]);
    expect(persisted()).toEqual(["ma", "ma"]);
    expect(readLocalCustomIndicators()).toEqual([]);
  });

  it("처음 고치면 지표와 차트의 선을 저장한다", async () => {
    const session = opened({ kind: "new", cellId: CELL });
    write(session, 'plot(close, "값")');
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.source)).toEqual(['plot(close, "값")']));
    expect(persisted()).toEqual(["ma", "ma", "custom"]);
  });

  it("틀린 코드부터 적어도 마지막으로 맞은 코드와 선을 저장한다", async () => {
    const session = opened({ kind: "new", cellId: CELL });
    write(session, "plot(clos");
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["새 지표"]));
    expect(persisted()).toEqual(["ma", "ma", "custom"]);
  });
});
