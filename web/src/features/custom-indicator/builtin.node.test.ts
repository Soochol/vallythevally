import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { IndicatorSpec } from "../../api/generated/IndicatorSpec";
import type { IndicatorConfig } from "../../chart/settings";
import initEngine, * as engine from "../../wasm/indicators/indicators.js";
import initScript, * as script from "../../wasm/script/script.js";
import { computeAnchoredVwap } from "../../chart/indicators/anchoredVwap";
import { viCountColumn } from "../../chart/indicators/materialSeries";
import { scriptArguments } from "../../chart/indicators/wasm";
import { columnsOf, computeAnchoredVwapForBars } from "../../chart/indicators/replayFuture";
import { kstDay } from "../../lib/kst";
import { type IndicatorSpec as AnySpec, KIND_ORDER, KINDS } from "../../chart/indicators/kinds";
import { opensAsCode } from "../../chart/indicators/kinds";
import { builtinSource } from "./builtin";

const BARS = 400;
const columns = { t: new Float64Array(BARS), open: new Float64Array(BARS), high: new Float64Array(BARS), low: new Float64Array(BARS), close: new Float64Array(BARS), volume: new Float64Array(BARS) };

beforeAll(async () => {
  await initEngine({ module_or_path: await readFile(new URL("../../wasm/indicators/indicators_bg.wasm", import.meta.url)) });
  await initScript({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
  const csv = await readFile(new URL("../../../../crates/indicators/tests/reference/input.csv", import.meta.url), "utf8");
  const [, ...rows] = csv.trim().split("\n").filter((line) => !line.startsWith("#"));
  expect(rows).toHaveLength(BARS);
  rows.forEach((row, index) => {
    const [open, high, low, close, volume] = row.split(",").map(Number) as [number, number, number, number, number];
    columns.t[index] = 1_700_000_000 + index * 86_400;
    columns.open[index] = open;
    columns.high[index] = high;
    columns.low[index] = low;
    columns.close[index] = close;
    columns.volume[index] = volume;
  });
});

const config = (spec: AnySpec, panel = "price", extra: Partial<IndicatorConfig> = {}): IndicatorConfig => ({ id: `${spec.kind}-1`, spec, panel, visible: true, style: { colors: [], width: 1 }, ...extra });

const MATERIAL_VALUES: Readonly<Record<string, number>> = { program_net: 2, program_qty: 3, program_day: 5, foreign_net: 7, ask_total: 11, bid_total: 13 };
const closeTimes = (factor: number) => Array.from(columns.close, (value) => value * factor);
const read = (configs: readonly IndicatorConfig[], clickedId?: string) => builtinSource(configs, "D", clickedId);

function scriptLines(source: string, fed: Readonly<Record<string, Float64Array>> = {}, value = estimatedTraded()) {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]!.message);
  const { t, open, high, low, close, volume } = columns;
  const materials = { ...Object.fromEntries(Object.entries(MATERIAL_VALUES).map(([name, factor]) => [name, Float64Array.from(closeTimes(factor))])), ...fed };
  const names = analysis.indicator.series.filter((name) => Object.hasOwn(materials, name));
  const run = new script.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, value, names, Float64Array.from(names.flatMap((name) => Array.from(materials[name]!))), "D", [], new Uint32Array(), new Float64Array(), new Uint8Array());
  const lines = analysis.indicator.plots.map((plot, index) => ({ label: plot.label, shift: plot.shift, values: Array.from(run.line(index)) }));
  run.free();
  return { indicator: analysis.indicator, lines };
}

const estimatedTraded = () => columns.close.map((close, index) => ((columns.high[index]! + columns.low[index]! + close) / 3) * columns.volume[index]!);

function engineLines(spec: IndicatorSpec, tradedValue: Float64Array = estimatedTraded()) {
  const { t, open, high, low, close, volume } = columns;
  const run = new engine.WasmEngine(JSON.stringify(spec), t, open, high, low, close, volume, tradedValue);
  const lines = run.lines().map((id, index) => ({ id, shift: run.shift(index), values: Array.from(run.line(index)) }));
  run.free();
  return lines;
}

function differences(wanted: readonly number[], found: readonly number[]) {
  return wanted.flatMap((value, index) => {
    const other = found[index]!;
    const same = Number.isNaN(value) ? Number.isNaN(other) : Math.abs(value - other) <= 1e-7 * Math.max(1, Math.abs(value));
    return same ? [] : [{ index, value, other }];
  }).slice(0, 3);
}

const ORIGINALS: readonly IndicatorSpec[] = [
  { kind: "ma", method: "sma", period: 20 },
  { kind: "ma", method: "ema", period: 60 },
  { kind: "bollinger", period: 20, k: 2 },
  { kind: "bollinger", period: 13, k: 2.5 },
  { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
  { kind: "ichimoku", conversion: 7, base: 22, spanB: 44, displacement: 1 },
  { kind: "volume", maPeriod: 20 },
  { kind: "volume", maPeriod: null },
  { kind: "tradedValue", maPeriod: 20 },
  { kind: "tradedValue", maPeriod: null },
  { kind: "rsi", period: 14, signal: 9 },
  { kind: "rsi", period: 7, signal: null },
  { kind: "macd", fast: 12, slow: 26, signal: 9 },
  { kind: "stochSlow", k: 14, d: 3, smooth: 3 },
  { kind: "stochSlow", k: 5, d: 4, smooth: 2 },
];

describe("기본 지표의 코드", () => {
  it.each(ORIGINALS)("원본과 같은 값과 같은 옮기기로 그린다: %o", (spec) => {
    const built = read([config(spec)])!;
    const { lines } = scriptLines(built.source);
    const originals = engineLines(spec);
    expect(originals.length).toBeGreaterThan(0);
    originals.forEach((original, index) => {
      expect([original.id, lines[index]!.shift]).toEqual([original.id, original.shift]);
      expect([original.id, differences(original.values, lines[index]!.values)]).toEqual([original.id, []]);
    });
    expect(lines.slice(originals.length).every((guide) => new Set(guide.values).size === 1)).toBe(true);
  });

  it("주식의 거래대금은 실린 거래대금이 있으면 그 값, 없으면 (고가+저가+종가)÷3 × 거래량이고 코드의 value와 같다", () => {
    const bars = Array.from(columns.t, (t, i) => {
      const [o, h, l, c, v] = [columns.open[i]!, columns.high[i]!, columns.low[i]!, columns.close[i]!, columns.volume[i]!];
      return i % 3 === 0 ? { t, o, h, l, c, v, a: Math.round(c * v * 1.07) } : { t, o, h, l, c, v };
    });
    const spec: IndicatorSpec = { kind: "tradedValue", maPeriod: 20 };
    const value = Float64Array.from(columnsOf(bars, false).value);
    const drawn = engineLines(spec, value);
    const { lines } = scriptLines(read([config(spec)])!.source, {}, value);
    expect(drawn[0]!.values).toEqual(bars.map((bar) => bar.a ?? ((bar.h + bar.l + bar.c) / 3) * bar.v));
    drawn.forEach((original, index) => expect(differences(original.values, lines[index]!.values)).toEqual([]));
  });

  const indexBars = (carried: (index: number) => number | undefined = () => undefined) =>
    Array.from(columns.t, (t, i) => ({ t, o: columns.open[i]!, h: columns.high[i]!, l: columns.low[i]!, c: columns.close[i]!, v: columns.volume[i]!, a: carried(i) }));
  const blank = (values: ArrayLike<number>) => Array.from(values).every(Number.isNaN);

  it("지수 분봉의 거래대금은 원본 지표처럼 코드에서도 막대와 평균선이 없다", () => {
    const value = Float64Array.from(columnsOf(indexBars(), true).value);
    const spec: IndicatorSpec = { kind: "tradedValue", maPeriod: 20 };
    const drawn = engineLines(spec, value);
    const { lines } = scriptLines(read([config(spec)])!.source, {}, value);
    expect(drawn.map((line) => blank(line.values))).toEqual([true, true]);
    drawn.forEach((original, index) => expect(differences(original.values, lines[index]!.values)).toEqual([]));
    expect(blank(scriptLines('plot(value, "거래대금")', {}, value).lines[0]!.values)).toBe(true);
  });

  it("지수의 진행 중인 봉과 확정한 봉도 거래대금을 어림하지 않는다", () => {
    const nothing = new Float64Array();
    const run = new script.IndicatorRun('plot(value, "거래대금")', [], nothing, nothing, nothing, nothing, nothing, nothing, nothing, nothing, [], nothing, "1m", [], new Uint32Array(), nothing, new Uint8Array());
    expect(Array.from(run.preview(60, 2505, 2505, 2505, 2505, 1000, Number.NaN, nothing))).toEqual([Number.NaN]);
    expect(Array.from(run.pushConfirmed(60, 2505, 2505, 2505, 2505, 1000, Number.NaN, nothing))).toEqual([Number.NaN]);
    run.free();
  });

  it("지수 일봉·주봉·월봉의 value는 봉에 실린 거래대금이다", () => {
    const value = columnsOf(indexBars((i) => 1_000_000 + i), true).value;
    for (const base of ["D", "W", "M"] as const) {
      const run = new script.IndicatorRun(...scriptArguments('plot(value, "v")', {}, [], { ...columnsOf(indexBars(), true), value }, {}, base, {}));
      expect(Array.from(run.line(0))).toEqual(Array.from(value));
      run.free();
    }
  });

  it("tf로 읽는 지수의 봉도 실린 거래대금만 쓴다", () => {
    const daily = columnsOf(indexBars(), true);
    const weekly = (a: number | undefined) => columnsOf([{ t: columns.t[0]! - 7 * 86_400, o: 2500, h: 2500, l: 2500, c: 2500, v: 1000, a }], true);
    const lineOf = (a: number | undefined) => {
      const run = new script.IndicatorRun(...scriptArguments('plot(tf("1W", value), "v")', {}, [], daily, {}, "D", { "1W": weekly(a) }));
      const last = run.line(0)[BARS - 1]!;
      run.free();
      return last;
    };
    expect([lineOf(9_000_000), lineOf(undefined)]).toEqual([9_000_000, Number.NaN]);
  });

  it("symbol로는 지수를 읽을 수 없다", () => {
    const analysis = script.analyzeIndicator('plot(symbol("IDX:001", value), "v")');
    expect(analysis.ok ? "" : analysis.diagnostics[0]!.message).toContain("종목 코드는 숫자와 영문 대문자 6자");
  });

  it("처음 모양의 이름은 코드의 선 이름과 같다", () => {
    for (const spec of ORIGINALS) {
      const built = read([config(spec)])!;
      expect(built.look.plots.map((plot) => plot.label)).toEqual(scriptLines(built.source).lines.map((line) => line.label));
    }
  });

  it("이동평균은 켜진 선을 plot 하나씩 쓰고 그 선의 색과 굵기를 담는다", () => {
    const built = read([
      config({ kind: "ma", method: "sma", period: 5 }, "price", { style: { colors: ["ind-3"], width: 2 } }),
      config({ kind: "ma", method: "sma", period: 20 }, "price", { visible: false }),
      config({ kind: "ma", method: "ema", period: 5 }),
    ])!;
    expect(built.source).toBe('plot(sma(close, 5), "5")\nplot(ema(close, 5), "지수 5")');
    expect(built.look.plots[0]).toEqual({ label: "5", color: "ind-3", width: 2, view: "line" });
    expect([built.base, built.look.place]).toEqual(["이동평균", "price"]);
  });

  it("거래량 막대와 MACD 히스토그램은 원본처럼 막대이고 색을 정하지 않는다", () => {
    const volume = read([config({ kind: "volume", maPeriod: 20 }, "volume")])!;
    expect(volume.look.plots[0]).toEqual({ label: "거래량", color: null, width: 1, view: "bar" });
    expect(volume.look.place).toBe("own");
    const traded = read([config({ kind: "tradedValue", maPeriod: 20 }, "traded")])!;
    expect(traded.source).toBe('plot(value, "거래대금")\nplot(sma(value, 20), "이동평균")');
    expect(traded.look.plots[0]).toEqual({ label: "거래대금", color: null, width: 1, view: "bar" });
    expect(traded.look.place).toBe("own");
    const macd = read([config({ kind: "macd", fast: 12, slow: 26, signal: 9 }, "macd")])!;
    expect(macd.look.plots.at(-1)).toEqual({ label: "히스토그램", color: null, width: 1, view: "bar" });
  });

  it("일목균형표에서 끈 선은 숨김으로 담는다", () => {
    const built = read([
      config({ kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "price", {
        style: { colors: [], width: 1, ichimoku: { showCloud: true, showConversion: true, showBase: true, showSpanA: true, showSpanB: true, showLagging: false, cloudOpacity: 0.2 } },
      }),
    ])!;
    expect(built.look.plots.map((plot) => plot.view)).toEqual(["line", "line", "line", "line", "hidden"]);
    expect(built.source).toContain('plot(close, "후행스팬", shift=-25)');
    expect(built.source).toContain('plot(ichimoku_span_a(9, 26), "선행스팬 A", shift=25)');
  });

  it("이동평균은 선이 많아도 지표가 그릴 수 있는 만큼만 담는다", () => {
    const built = read(Array.from({ length: 17 }, (_, i) => config({ kind: "ma", method: "sma", period: i + 2 })))!;
    expect(script.analyzeIndicator(built.source)).toMatchObject({ ok: true });
  });

  it("원본이 점선인 선은 점선으로, 굵기는 원본 그대로 담는다", () => {
    const built = read([config({ kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 })])!;
    expect(built.look.plots.map((plot) => [plot.width, plot.dash ?? "solid"])).toEqual([[1.6, "solid"], [2, "solid"], [1, "solid"], [1, "solid"], [1.2, "dashed"]]);
    const guides = read([config({ kind: "rsi", period: 14, signal: null }, "rsi")])!.look.plots.slice(1);
    expect(guides.map((plot) => plot.dash)).toEqual(["dashed", "dashed"]);
  });

  it("선마다 고른 굵기·모양·끄기를 코드의 선에 그대로 담는다", () => {
    const built = read([config({ kind: "bollinger", period: 20, k: 2 }, "price", { style: { colors: ["ind-1"], width: 1, lines: { upper: { width: 4, dash: "dotted" }, lower: { hidden: true } } } })])!;
    expect(built.look.plots.map((plot) => [plot.width, plot.dash ?? "solid", plot.view])).toEqual([[4, "dotted", "line"], [1, "solid", "line"], [1, "solid", "hidden"]]);
  });

  it("코드 열기 단추가 있는 지표는 모두 읽을 수 있는 코드가 되고, 없는 지표는 봉마다 값 하나로 옮길 수 없는 것뿐이다", () => {
    const shut = KIND_ORDER.filter((kind) => !opensAsCode(KINDS[kind].defaults));
    expect(shut).toEqual(["volumeProfile", "quoteDepth", "freshWall"]);
    for (const kind of KIND_ORDER) {
      for (const period of ["1m", "D", "Y"] as const) {
        const spec = KINDS[kind].defaults;
        const built = builtinSource([config(spec, KINDS[kind].place === "price" ? "price" : kind)], period);
        expect([kind, built !== null]).toEqual([kind, opensAsCode(spec)]);
        if (!built) continue;
        const analysis = script.analyzeIndicator(built.source);
        expect([kind, analysis.diagnostics]).toEqual([kind, []]);
        expect([kind, analysis.ok && analysis.indicator.plots.map((plot) => plot.label)]).toEqual([kind, built.look.plots.map((plot) => plot.label)]);
      }
    }
  });

  it("뜻이 달라지는 설정은 단추도 코드도 없다", () => {
    const specs: AnySpec[] = [
      { kind: "foreignBrokerFlow", view: "area", source: "top5", displayMode: "both" },
      { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "low", anchorTime: null },
    ];
    for (const spec of specs) expect([opensAsCode(spec), read([config(spec)])]).toEqual([false, null]);
    expect(read([])).toBeNull();
  });

  it.each([null, 150])("기준점 VWAP은 원본과 같은 값을 가격 위에 그린다: %o번째 봉부터", (from) => {
    const spec: AnySpec = { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: from === null ? "open" : "custom", anchorTime: from === null ? null : columns.t[from]! };
    const { indicator, lines } = scriptLines(read([config(spec)])!.source);
    const bars = Array.from(columns.t, (t, i) => ({ t, o: columns.open[i]!, h: columns.high[i]!, l: columns.low[i]!, c: columns.close[i]!, v: columns.volume[i]! }));
    const wanted = computeAnchoredVwap(bars, columns.t[from ?? 0]!, "hlc3");
    const near = (key: "vwap" | "upper1" | "lower1" | "upper2" | "lower2", index: number) => {
      const found = lines[index]!.values.slice(from ?? 0);
      return wanted.every((point, i) => Math.abs(point[key] - found[i]!) <= 1e-3 * point.vwap);
    };
    expect([near("vwap", 0), near("upper1", 1), near("lower1", 2), near("upper2", 3), near("lower2", 4)]).toEqual([true, true, true, true, true]);
    expect(lines[0]!.values.slice(0, from ?? 0).every(Number.isNaN)).toBe(true);
    expect(indicator.place).toBe("price");
  });

  it.each(["hlc3", "close"] as const)("VI 기준점 VWAP은 마지막 VI 뒤 모든 봉에서 원본과 값이 같다: %s", (priceSource) => {
    const spec: AnySpec = { kind: "anchoredVwap", priceSource, showBands: true, anchorPreset: "vi", anchorTime: null };
    const bars = Array.from(columns.t, (t, i) => ({ t, o: columns.open[i]!, h: columns.high[i]!, l: columns.low[i]!, c: columns.close[i]!, v: columns.volume[i]! }));
    const triggers = [bars[40]!.t + 60, bars[150]!.t, bars[300]!.t + 3_600];
    const { indicator, lines } = scriptLines(read([config(spec)])!.source, { vi_count: viCountColumn(bars, "D", triggers, new Set(bars.map((bar) => kstDay(bar.t)))) });
    const wanted = computeAnchoredVwapForBars(spec, bars, triggers);
    const keys = ["vwap", "upper1", "lower1", "upper2", "lower2"] as const;
    expect(opensAsCode(spec)).toBe(true);
    expect(wanted.map((point) => point.t)).toEqual(bars.slice(301).map((bar) => bar.t));
    expect(keys.map((_, line) => lines[line]!.values.slice(301))).toEqual(keys.map((key) => wanted.map((point) => point[key])));
    expect(lines[0]!.values.slice(0, 41).every(Number.isNaN)).toBe(true);
    expect(indicator.place).toBe("price");
  });

  it("프로그램 수급의 누적은 분봉에서 그날 누적, 일봉에서 첫 봉부터의 합이다", () => {
    const spec: AnySpec = { kind: "programFlow", view: "lineOscillator", displayMode: "both", aggregation: "cumulative", unit: "eok", showShare: true };
    expect(builtinSource([config(spec, "flow")], "1m")!.source).toBe('plot(program_net, "순매수", own_scale=True)\nplot(program_day, "누적")\nplot(program_share, "비중", own_scale=True)');
    expect(builtinSource([config(spec, "flow")], "D")!.source).toContain('plot(cum(program_net), "누적")');
  });

  it("수급과 총잔량은 단위를 따라가고 값을 그대로 읽는다", () => {
    const shares = read([config({ kind: "foreignFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "shares" }, "flow")])!;
    expect(shares.source).toBe('plot(foreign_net / close, "순매수")');
    expect(scriptLines(shares.source).lines[0]!.values.every((value) => Math.abs(value - 7) < 1e-9)).toBe(true);
    const net = read([config({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true }, "quote")])!;
    expect(scriptLines(net.source).lines[0]!.values[0]).toBeCloseTo(columns.close[0]! * -2);
  });
});
