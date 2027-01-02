import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ICHIMOKU_STYLE, ichimokuStyleOf, type IndicatorConfig } from "../../chart/settings";
import { toWireWindow } from "../../persist/windowStates";
import { readLocalCustomIndicators, refreshLibrary, resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import type { IndicatorCodeTarget } from "../../stores/codePanel";
import { ensureCustomIndicators, LOCAL_CUSTOM_INDICATORS_KEY, saveEntry, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import initScript, * as script from "../../wasm/script/script.js";
import { RECIPES } from "./dictionary/recipes";
import { openPanelSession, type PanelSession } from "./panelSession";
import { untilIdle } from "../../test/untilIdle";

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

const settled = untilIdle;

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
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    write(session, 'plot(sma(close, 7), "5")');
    expect(kinds()).toEqual(["custom"]);
    useLayoutStore.getState().setPeriod(CELL, "5m");
    session.undo();
    await vi.waitFor(() => expect(names()).toEqual([]));
    useLayoutStore.getState().setPeriod(CELL, "D");
    expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
  });

  it("같은 기본 지표를 다시 고치면 다음 번호를 붙인다", async () => {
    write(opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL }), 'plot(sma(close, 7), "7")');
    await vi.waitFor(() => expect(names()).toEqual(["이동평균 2"]));
    arrange([ma("m9", 9)]);
    write(opened({ kind: "builtin", configId: "m9", chart: CELL, beside: CELL }), 'plot(sma(close, 8), "8")');
    await vi.waitFor(() => expect(names()).toEqual(["이동평균 2", "이동평균 3"]));
  });

  it("원본을 되살리지 못하면 복사본 문서를 지우지 않는다", async () => {
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    write(session, 'plot(sma(close, 7), "5")');
    await vi.waitFor(() => expect(names()).toEqual(["이동평균 2"]));
    useLayoutStore.getState().removeIndicator(CELL, lines()[0]!.id);
    session.undo();
    await new Promise((done) => setTimeout(done, 0));
    expect(names()).toEqual(["이동평균 2"]);
  });

  it("한 번의 조작으로 코드와 선 모양이 함께 바뀌면 되돌리기 한 번으로 원본이다", () => {
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    write(session, 'plot(sma(close, 6), "6")\nplot(sma(close, 20), "20")');
    session.edit({ type: "look", label: "6", patch: { color: "ind-1", width: 1, view: "line" } });
    session.undo();
    expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
  });

  it("이동평균이 16개를 넘으면 누른 선을 포함한 16개만 코드로 만들고 나머지는 그대로 둔다", () => {
    arrange(Array.from({ length: 18 }, (_, i) => ma(`m${i}`, i + 2)));
    const session = opened({ kind: "builtin", configId: "m17", chart: CELL, beside: CELL });
    const source = session.snapshot().panel.source;
    expect(labels(source)).toHaveLength(16);
    expect(source).toContain("sma(close, 19)");
    write(session, `# 고침\n${source}`);
    expect(lines().filter((config) => config.spec.kind === "ma").map((config) => config.id)).toEqual(["m15", "m16"]);
    expect(kinds().filter((kind) => kind === "custom")).toHaveLength(1);
  });

  it("구름을 끈 일목균형표를 고쳐도 구름은 꺼진 채다", () => {
    arrange([{ id: "ichi", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: [], width: 1, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showCloud: false } } }]);
    const session = opened({ kind: "builtin", configId: "ichi", chart: CELL, beside: CELL });
    write(session, `# 고침\n${session.snapshot().panel.source}`);
    expect(ichimokuStyleOf(lines()[0]!.style).showCloud).toBe(false);
  });

  it.each([
    ["거래량", { id: "v", spec: { kind: "volume", maPeriod: null }, panel: "own", visible: true, style: { colors: [], width: 1, barOpacity: 0.7 } }, 0.7],
    ["MACD 히스토그램", { id: "v", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "own", visible: true, style: { colors: [], width: 1 } }, 0.32],
  ] as const)("%s 막대의 진하기는 복사본에서도 같다", (_name, config, opacity) => {
    arrange([structuredClone(config) as unknown as IndicatorConfig]);
    const session = opened({ kind: "builtin", configId: "v", chart: CELL, beside: CELL });
    write(session, `# 고침\n${session.snapshot().panel.source}`);
    expect(lines()[0]!.style.barOpacity).toBe(opacity);
  });

  it("켜진 이동평균이 없고 숨긴 것만 있으면 숨긴 이동평균으로 연다", () => {
    arrange([ma("m33", 33, false), ma("m44", 44, false)]);
    const session = opened({ kind: "builtin", configId: "m33", chart: CELL, beside: CELL });
    expect(session.snapshot().panel.source).toBe('plot(sma(close, 33), "33")\nplot(sma(close, 44), "44")');
  });
});

it("코드의 처음 값을 고쳤다가 되돌리면 그 차트에서 고른 숫자도 돌아온다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: 'n = param(20, 5, 120)\nplot(sma(close, n), "평균")', look: { place: null, plots: [] } });
  const configId = useLayoutStore.getState().addIndicator(CELL, { kind: "custom", indicatorId: "mine", params: { n: 50 }, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  const session = opened({ kind: "mine", indicatorId: "mine", configId, chart: CELL, beside: CELL });
  write(session, 'n = param(30, 5, 120)\nplot(sma(close, n), "평균")');
  session.undo();
  expect(lines().find((config) => config.id === configId)!.spec).toMatchObject({ params: { n: 50 } });
});

it("이름 끝의 공백은 저장하는 이름에 남지 않는다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: 'plot(close, "값")', look: { place: null, plots: [] } });
  const session = opened({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  session.edit({ type: "name", name: "내 평균 " });
  session.end();
  await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.name)).toEqual(["내 평균"]));
  expect(names()).toEqual(["내 평균"]);
});

describe("다시 하기", () => {
  const mine = async () => {
    await saveEntry({ id: "mine", name: "내 것", source: 'plot(close, "값")', look: { place: null, plots: [] } });
    return opened({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  };
  const text = (session: PanelSession) => session.snapshot().panel.source;

  it("되돌린 것을 차례로 다시 하고, 새로 고치면 다시 할 것이 없다", async () => {
    const session = await mine();
    session.write('plot(open, "값")', "whole");
    session.write('plot(high, "값")', "whole");
    session.undo();
    session.undo();
    session.redo();
    expect(text(session)).toBe('plot(open, "값")');
    session.redo();
    expect(text(session)).toBe('plot(high, "값")');
    session.undo();
    session.write('plot(low, "값")', "whole");
    session.redo();
    expect(text(session)).toBe('plot(low, "값")');
  });

  it("다시 한 것도 한 번에 하나씩 되돌린다", async () => {
    const session = await mine();
    session.write('plot(open, "값")', "whole");
    session.write('plot(high, "값")', "whole");
    session.undo();
    session.redo();
    session.undo();
    expect(text(session)).toBe('plot(open, "값")');
  });
});

describe("새 지표", () => {
  it("아무것도 적지 않고 닫으면 지표도 차트의 선도 남지 않는다", async () => {
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    expect(session.snapshot().panel).toMatchObject({ name: "새 지표", source: "", description: "" });
    session.end();
    await new Promise((done) => setTimeout(done, 0));
    expect([names(), kinds(), readLocalCustomIndicators()]).toEqual([[], ["ma", "ma"], []]);
  });

  it.each([
    ["틀린 코드를 거친 뒤", ['plot(close, "종가")', "plot(clos"]],
    ["코드를 두 번 고친 뒤", ['plot(close, "종가")', 'plot(open, "시가")']],
    ["코드를 한 번 적고", ['plot(close, "종가")']],
  ])("%s 저장이 끝나기 전에 끝까지 되돌리고 닫으면 남지 않는다", async (_, sources) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 5000));
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    for (const source of sources) write(session, source);
    while (session.snapshot().panel.history.length > 0) session.undo();
    session.end();
    await settled();
    expect(names()).toEqual([]);
    expect(readLocalCustomIndicators()).toEqual([]);
    expect(kinds()).toEqual(["ma", "ma"]);
  });

  it.each([
    ["이름", { type: "name", name: "내 선" }],
    ["설명", { type: "description", description: "종가를 긋는다" }],
  ] as const)("%s만 남기고 코드를 끝까지 되돌린 지표는 닫아도 지우지 않는다", async (_, change) => {
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    write(session, 'plot(close, "종가")');
    while (session.snapshot().panel.history.length > 0) session.undo();
    session.edit(change);
    session.end();
    await settled();
    expect(readLocalCustomIndicators()).toEqual([expect.objectContaining({ source: "", [change.type]: Object.values(change)[1] })]);
  });

  it("처음 그릴 수 있게 되면 지표를 저장하고 차트에 선을 넣는다", async () => {
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    write(session, "plot(clos");
    await vi.waitFor(() => expect(names()).toEqual(["새 지표"]));
    expect(kinds()).toEqual(["ma", "ma"]);
    write(session, 'plot(close, "값")');
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.source)).toEqual(['plot(close, "값")']));
    expect(persisted()).toEqual(["ma", "ma", "custom"]);
  });

  it.each(RECIPES.map((recipe) => [recipe.ko, recipe] as const))("예시 %s를 고르면 코드와 이름과 설명이 저장된다", async (_name, recipe) => {
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    write(session, recipe.insert);
    session.fill(recipe.ko, recipe.description);
    session.end();
    await vi.waitFor(() => expect(readLocalCustomIndicators()).toMatchObject([{ name: recipe.ko, description: recipe.description, source: recipe.insert }]));
    expect(kinds()).toEqual(["ma", "ma", "custom"]);
  });

  it("예시는 사용자가 적은 이름과 설명을 덮지 않는다", async () => {
    const session = opened({ kind: "new", chart: CELL, beside: CELL });
    session.edit({ type: "name", name: "내 것" });
    session.edit({ type: "description", description: "내가 적은 설명" });
    write(session, RECIPES[0]!.insert);
    session.fill(RECIPES[0]!.ko, RECIPES[0]!.description);
    expect(session.snapshot().panel).toMatchObject({ name: "내 것", description: "내가 적은 설명" });
  });
});

describe("숫자와 색만 바꾸기", () => {
  const openMa = () => opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });

  it("숫자를 바꾸면 복사본 없이 기본 지표 설정과 코드가 바뀌고, 되돌리면 돌아온다", () => {
    const session = openMa();
    expect(session.tuneNumber(0, 7)).toBe(true);
    expect([kinds(), names()]).toEqual([["ma", "ma"], []]);
    expect(lines()[0]!.spec).toMatchObject({ kind: "ma", period: 7 });
    expect(session.snapshot().panel.source).toContain("sma(close, 7)");
    session.undo();
    expect(lines()[0]!.spec).toMatchObject({ period: 5 });
    expect(session.snapshot().panel.source).toContain("sma(close, 5)");
  });

  it("되돌린 숫자를 다시 하면 기본 지표가 다시 바뀌고, 또 되돌릴 수 있다", () => {
    const session = openMa();
    session.tuneNumber(0, 7);
    session.undo();
    session.redo();
    expect(lines()[0]!.spec).toMatchObject({ period: 7 });
    expect(session.snapshot().panel.source).toContain("sma(close, 7)");
    session.undo();
    expect(lines()[0]!.spec).toMatchObject({ period: 5 });
  });

  it("검사기가 받지 않는 숫자는 설정도 코드도 그대로 두고 복사본을 만들지 않는다", () => {
    const result = openPanelSession({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL }, analyze, () => {}, () => false);
    if (!("session" in result)) throw new Error(result.refused);
    expect(result.session.tuneNumber(0, 9999)).toBe(true);
    expect([lines()[0]!.spec, kinds(), names()]).toMatchObject([{ period: 5 }, ["ma", "ma"], []]);
  });

  it("색과 굵기를 바꾸면 복사본 없이 기본 지표의 모양이 바뀐다", () => {
    const session = openMa();
    session.edit({ type: "look", label: "5", patch: { color: "ind-4" } });
    session.edit({ type: "look", label: "5", patch: { width: 3 } });
    expect([kinds(), names()]).toEqual([["ma", "ma"], []]);
    expect(lines()[0]!.style).toMatchObject({ colors: ["ind-4"], width: 3 });
  });

  it("차트에서 바꾼 숫자를 열린 코드가 따라간다", () => {
    const session = openMa();
    useLayoutStore.getState().updateIndicator(CELL, "m5", { spec: { kind: "ma", method: "sma", period: 9 } });
    expect(session.snapshot().panel.source).toContain("sma(close, 9)");
  });
});

describe("복사본과 처음 코드", () => {
  const SOURCE = 'plot(sma(close, 10), "평균")';

  it("다시 열어도 처음 코드로 되돌리고 되돌리기 한 번으로 무른다", async () => {
    const first = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    const origin = first.snapshot().panel.source;
    write(first, 'plot(sma(close, 7), "7")');
    first.end();
    await vi.waitFor(() => expect(readLocalCustomIndicators()).toMatchObject([{ originSource: origin, description: "최근 가격의 평균선" }]));

    const again = opened({ kind: "mine", indicatorId: useCustomIndicators.getState().entries[0]!.id, configId: null, chart: CELL, beside: CELL });
    expect(again.snapshot().panel.origin).toBe(origin);
    again.restoreOrigin();
    expect(again.snapshot().panel.source).toBe(origin);
    again.undo();
    expect(again.snapshot().panel.source).toBe('plot(sma(close, 7), "7")');
  });

  it("복사본 만들기는 처음 코드를 가진 복사본을 열고 차트의 선을 바꾼다", async () => {
    await saveEntry({ id: "mine", name: "내 것", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
    const configId = useLayoutStore.getState().addIndicator(CELL, { kind: "custom", indicatorId: "mine", params: {}, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
    const session = opened({ kind: "mine", indicatorId: "mine", configId, chart: CELL, beside: CELL });
    const open = vi.fn();
    session.duplicate(open);
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    const copy = useCustomIndicators.getState().entries.find((entry) => entry.id !== "mine")!;
    expect(copy).toMatchObject({ name: "내 것 복사본", source: SOURCE, originSource: SOURCE, description: "설명" });
    expect(lines().find((config) => config.id === configId)!.spec).toMatchObject({ indicatorId: copy.id });
    expect(open).toHaveBeenCalledWith({ kind: "mine", indicatorId: copy.id, configId, chart: CELL, beside: CELL });
  });
});

describe("판을 연 채 차트가 달라질 때", () => {
  const recolor = { type: "look", label: "5", patch: { color: "ind-4" } } as const;
  const rsi: IndicatorConfig = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "price", visible: true, style: { colors: ["ind-1", "ind-2"], width: 1 } };
  const settle = untilIdle;

  it("이동평균 하나를 지우면 코드에서 빠지고 남은 선의 색과 숫자는 복사본 없이 바뀐다", async () => {
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    useLayoutStore.getState().removeIndicator(CELL, "m20");
    expect(session.snapshot().panel.source).toBe('plot(sma(close, 5), "5")');
    session.edit(recolor);
    expect(session.tuneNumber(0, 6)).toBe(true);
    await settle();
    expect(lines()).toMatchObject([{ id: "m5", spec: { period: 6 }, style: { colors: ["ind-4"] } }]);
    expect(names()).toEqual([]);
  });

  it("누른 이동평균을 지워도 남은 선의 코드를 보인다", () => {
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    useLayoutStore.getState().removeIndicator(CELL, "m5");
    expect(session.snapshot().panel.source).toBe('plot(sma(close, 20), "20")');
  });

  it("그 지표가 없는 봉 주기에서 색과 숫자를 바꾸면 복사본을 만들지 않고 알린다", async () => {
    arrange([rsi]);
    const session = opened({ kind: "builtin", configId: "rsi", chart: CELL, beside: CELL });
    useLayoutStore.getState().setPeriod(CELL, "5m");
    const before = lines();
    expect(session.tuneNumber(0, 15)).toBe(true);
    session.edit({ ...recolor, label: "RSI" });
    await settle();
    expect(names()).toEqual([]);
    expect(lines()).toEqual(before);
    expect(useSelectionStore.getState().toasts.at(-1)?.text).toBe("지금 차트에 없는 지표라 바꾸지 않았습니다");
  });

  it("그 지표가 없는 봉 주기에서 코드를 고치면 복사본이 차트에 들어가고 되돌리면 빠진다", async () => {
    arrange([rsi]);
    const session = opened({ kind: "builtin", configId: "rsi", chart: CELL, beside: CELL });
    useLayoutStore.getState().setPeriod(CELL, "5m");
    const before = lines();
    write(session, 'plot(rsi(close, 15), "RSI")');
    expect(kinds()).toEqual([...before.map((config) => config.spec.kind), "custom"]);
    session.undo();
    await vi.waitFor(() => expect(names()).toEqual([]));
    expect(lines()).toEqual(before);
  });

  it("숨긴 이동평균은 코드를 고쳐도 차트에 남고 되돌리면 숨긴 채다", () => {
    const session = opened({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
    useLayoutStore.getState().updateIndicator(CELL, "m20", { visible: false });
    write(session, 'plot(sma(close, 7), "7")');
    expect(lines()).toMatchObject([{ spec: { kind: "custom" } }, { id: "m20", visible: false }]);
    session.undo();
    expect(lines()).toMatchObject([{ id: "m5", visible: true }, { id: "m20", visible: false }]);
  });

  it("틀린 코드로 닫은 새 지표를 다시 열어 고치면 차트에 들어간다", async () => {
    const first = opened({ kind: "new", chart: CELL, beside: CELL });
    write(first, "plot(clos");
    await vi.waitFor(() => expect(names()).toEqual(["새 지표"]));
    first.end();
    await settle();
    const again = opened({ kind: "mine", indicatorId: useCustomIndicators.getState().entries[0]!.id, configId: null, chart: CELL, beside: CELL });
    write(again, 'plot(close, "값")');
    write(again, 'plot(open, "값")');
    await settle();
    expect(kinds()).toEqual(["ma", "ma", "custom"]);
  });
});

describe("다른 탭에서 고친 지표", () => {
  const OLD = 'plot(close, "옛것")';
  const NEW = 'plot(open, "새것")';
  const editElsewhere = (source: string) => {
    const [held] = readLocalCustomIndicators();
    localStorage.setItem(LOCAL_CUSTOM_INDICATORS_KEY, JSON.stringify([{ ...held, source, revision: held!.revision + 1 }]));
    return refreshLibrary();
  };
  const openedMine = async (reopen: (target: IndicatorCodeTarget) => void) => {
    await saveEntry({ id: "a", name: "내것", source: OLD, look: { place: null, plots: [] } });
    const result = openPanelSession({ kind: "mine", indicatorId: "a", configId: null, chart: CELL, beside: CELL }, analyze, () => {}, undefined, reopen);
    if (!("session" in result)) throw new Error(result.refused);
    return result.session;
  };

  it("고치던 것이 없으면 새 코드로 다시 연다", async () => {
    const reopen = vi.fn();
    await openedMine(reopen);
    await editElsewhere(NEW);
    expect(reopen).toHaveBeenCalledExactlyOnceWith({ kind: "mine", indicatorId: "a", configId: null, chart: CELL, beside: CELL });
  });

  it("저장할 수 없는 코드를 고치던 중이면 그 코드를 그대로 둔다", async () => {
    const reopen = vi.fn();
    const session = await openedMine(reopen);
    write(session, "plot(clos");
    await editElsewhere(NEW);
    expect(reopen).not.toHaveBeenCalled();
    expect(session.snapshot().panel.source).toBe("plot(clos");
  });

  it("이 판에서 고쳐 저장한 것은 다시 열지 않는다", async () => {
    const reopen = vi.fn();
    const session = await openedMine(reopen);
    write(session, NEW);
    await vi.waitFor(() => expect(session.snapshot().save).toBe("saved"));
    await refreshLibrary();
    expect(readLocalCustomIndicators()[0]!.source).toBe(NEW);
    expect(reopen).not.toHaveBeenCalled();
  });
});

describe("그릴 차트 없이 고치기", () => {
  const beside = CELL;
  const untouched = () => [useLayoutStore.getState().layout, lines()] as const;

  it("새 지표를 저장하고 고치고 되돌려도 차트는 그대로다", async () => {
    const before = untouched();
    const session = opened({ kind: "new", chart: null, beside });
    write(session, 'plot(close, "값")');
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.source)).toEqual(['plot(close, "값")']));
    write(session, 'plot(open, "값")');
    session.edit({ type: "name", name: "시가" });
    session.previewParam("길이", 3);
    session.undo();
    session.undo();
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => [doc.name, doc.source])).toEqual([["새 지표", 'plot(close, "값")']]));
    expect([session.line(), session.drawn()]).toEqual([null, []]);
    session.end();
    expect(untouched()).toEqual(before);
  });

  it("내 지표를 열어 저장하고 되돌려도 차트는 그대로다", async () => {
    await saveEntry({ id: "mine", name: "내 선", source: 'length = param(5, 1, 9)\nplot(sma(close, length), "값")', look: { place: null, plots: [] } });
    const before = untouched();
    const session = opened({ kind: "mine", indicatorId: "mine", configId: null, chart: null, beside });
    expect([session.line(), session.drawn()]).toEqual([null, []]);
    session.edit({ type: "param", key: "length", value: 7 });
    session.edit({ type: "place", place: "own" });
    write(session, 'plot(close, "값")');
    await vi.waitFor(() => expect(readLocalCustomIndicators().map((doc) => doc.source)).toEqual(['plot(close, "값")']));
    session.undo();
    await vi.waitFor(() => expect(readLocalCustomIndicators()[0]?.source).toContain("param(5, 1, 9)"));
    session.end();
    expect(untouched()).toEqual(before);
  });
});
