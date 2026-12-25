import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { IndicatorSpec } from "../../api/generated/IndicatorSpec";
import type { IndicatorConfig } from "../../chart/settings";
import initEngine, * as engine from "../../wasm/indicators/indicators.js";
import initScript, * as script from "../../wasm/script/script.js";
import { builtinNotice, builtinSource } from "./builtin";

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

const config = (spec: IndicatorSpec, panel = "price", extra: Partial<IndicatorConfig> = {}): IndicatorConfig => ({ id: `${spec.kind}-1`, spec, panel, visible: true, style: { colors: [], width: 1 }, ...extra });

function scriptLines(source: string) {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]!.message);
  const { t, open, high, low, close, volume } = columns;
  const run = new script.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, new Float64Array(BARS).fill(Number.NaN));
  const lines = analysis.indicator.plots.map((plot, index) => ({ label: plot.label, shift: plot.shift, values: Array.from(run.line(index)) }));
  run.free();
  return { indicator: analysis.indicator, lines };
}

function engineLines(spec: IndicatorSpec) {
  const { t, open, high, low, close, volume } = columns;
  const run = new engine.WasmEngine(JSON.stringify(spec), t, open, high, low, close, volume);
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
  { kind: "rsi", period: 14, signal: 9 },
  { kind: "rsi", period: 7, signal: null },
  { kind: "macd", fast: 12, slow: 26, signal: 9 },
  { kind: "stochSlow", k: 14, d: 3, smooth: 3 },
  { kind: "stochSlow", k: 5, d: 4, smooth: 2 },
];

describe("기본 지표의 코드", () => {
  it.each(ORIGINALS)("원본과 같은 값과 같은 옮기기로 그린다: %o", (spec) => {
    const built = builtinSource([config(spec)])!;
    const { lines } = scriptLines(built.source);
    const originals = engineLines(spec);
    expect(originals.length).toBeGreaterThan(0);
    originals.forEach((original, index) => {
      expect([original.id, lines[index]!.shift]).toEqual([original.id, original.shift]);
      expect([original.id, differences(original.values, lines[index]!.values)]).toEqual([original.id, []]);
    });
    expect(lines.slice(originals.length).every((guide) => new Set(guide.values).size === 1)).toBe(true);
  });

  it("처음 모양의 이름은 코드의 선 이름과 같다", () => {
    for (const spec of ORIGINALS) {
      const built = builtinSource([config(spec)])!;
      expect(built.look.plots.map((plot) => plot.label)).toEqual(scriptLines(built.source).lines.map((line) => line.label));
    }
  });

  it("이동평균은 켜진 선을 plot 하나씩 쓰고 그 선의 색과 굵기를 담는다", () => {
    const built = builtinSource([
      config({ kind: "ma", method: "sma", period: 5 }, "price", { style: { colors: ["ind-3"], width: 2 } }),
      config({ kind: "ma", method: "sma", period: 20 }, "price", { visible: false }),
      config({ kind: "ma", method: "ema", period: 5 }),
    ])!;
    expect(built.source).toBe('plot(sma(close, 5), "5")\nplot(ema(close, 5), "지수 5")');
    expect(built.look.plots[0]).toEqual({ label: "5", color: "ind-3", width: 2, view: "line" });
    expect([built.name, built.base, built.look.place]).toEqual(["내 이동평균", "이동평균", "price"]);
    expect(builtinNotice(built.base)).toBe("고치면 내 지표로 따로 저장됩니다. 기본 이동평균 지표는 그대로 있습니다.");
  });

  it("거래량 막대와 MACD 히스토그램은 원본처럼 막대이고 색을 정하지 않는다", () => {
    const volume = builtinSource([config({ kind: "volume", maPeriod: 20 }, "volume")])!;
    expect(volume.look.plots[0]).toEqual({ label: "거래량", color: null, width: 1, view: "bar" });
    expect(volume.look.place).toBe("own");
    const macd = builtinSource([config({ kind: "macd", fast: 12, slow: 26, signal: 9 }, "macd")])!;
    expect(macd.look.plots.at(-1)).toEqual({ label: "히스토그램", color: null, width: 1, view: "bar" });
  });

  it("일목균형표에서 끈 선은 숨김으로 담는다", () => {
    const built = builtinSource([
      config({ kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, "price", {
        style: { colors: [], width: 1, ichimoku: { showCloud: true, showConversion: true, showBase: true, showSpanA: true, showSpanB: true, showLagging: false, cloudOpacity: 0.2 } },
      }),
    ])!;
    expect(built.look.plots.map((plot) => plot.view)).toEqual(["line", "line", "line", "line", "hidden"]);
    expect(built.source).toContain('plot(close, "후행스팬", shift=-25)');
    expect(built.source).toContain('plot(ichimoku_span_a(9, 26), "선행스팬 A", shift=25)');
  });

  it("이동평균은 선이 많아도 지표가 그릴 수 있는 만큼만 담는다", () => {
    const built = builtinSource(Array.from({ length: 17 }, (_, i) => config({ kind: "ma", method: "sma", period: i + 2 })))!;
    expect(script.analyzeIndicator(built.source)).toMatchObject({ ok: true });
  });

  it("원본이 점선인 선은 점선으로, 굵기는 원본 그대로 담는다", () => {
    const built = builtinSource([config({ kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 })])!;
    expect(built.look.plots.map((plot) => [plot.width, plot.dashed === true])).toEqual([[1.6, false], [2, false], [1, false], [1, false], [1.2, true]]);
    const guides = builtinSource([config({ kind: "rsi", period: 14, signal: null }, "rsi")])!.look.plots.slice(1);
    expect(guides.map((plot) => plot.dashed)).toEqual([true, true]);
  });

  it("코드로 옮길 수 없는 지표는 없다고 답한다", () => {
    expect(builtinSource([])).toBeNull();
    expect(builtinSource([config({ kind: "quoteRatio", view: "area" } as unknown as IndicatorSpec)])).toBeNull();
  });
});
