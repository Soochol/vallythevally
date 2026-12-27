import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { alertOutputs, customOutputs } from "../../../../chart/indicators/custom";
import init, * as script from "../../../../wasm/script/script.js";
import { EXAMPLE_BARS } from "../../dictionary/exampleBars";
import { convertPine } from "./convert";
import { PINE_EXAMPLES } from "./examples";
import { REFUSED_PINE_EXAMPLES } from "./refusedExamples";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

interface Drawn {
  readonly kind: string;
  readonly label: string;
  readonly columns: number[][];
}

function drawn(source: string): Drawn[] {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics.map((one) => `${one.line}: ${one.message}`).join(", ")}\n${source}`);
  const { indicator } = analysis;
  const { t, open, high, low, close, volume } = EXAMPLE_BARS;
  const run = new script.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, new Float64Array(t.length).fill(Number.NaN), [], new Float64Array(), "D", [], new Uint32Array(), new Float64Array(), new Uint8Array());
  const columns = new Map(customOutputs(indicator).map((output) => [output.id, output.column]));
  const read = (id: `plot:${string}` | `mark:${string}` | `fill:${string}` | `background:${string}` | `bar_color:${string}`) => Array.from(run.line(columns.get(id as `plot:${string}`)!));
  const out: Drawn[] = [
    ...indicator.plots.map((plot) => ({ kind: `plot shift=${plot.shift}`, label: plot.label, columns: [read(`plot:${plot.label}`)] })),
    ...indicator.marks.map((mark) => ({ kind: `mark ${mark.side}`, label: mark.label, columns: [read(`mark:${mark.label}`)] })),
    ...indicator.fills.map((fill) => ({ kind: "fill", label: fill.label, columns: [read(`fill:${fill.label}:a`), read(`fill:${fill.label}:b`)] })),
    ...indicator.paints.map((paint) => ({ kind: paint.kind, label: paint.label, columns: [read(`${paint.kind}:${paint.label}`)] })),
    ...alertOutputs(indicator).map(({ label, column }) => ({ kind: "alert", label, columns: [Array.from(run.line(column))] })),
  ];
  run.free();
  return out;
}

const same = (a: number, b: number): boolean => (Number.isNaN(a) || Number.isNaN(b) ? Number.isNaN(a) && Number.isNaN(b) : Math.abs(a - b) <= Math.max(1e-9 * Math.abs(b), 1e-9 * Number(b === 0)));

function gapsOf(ours: Drawn, hand: Drawn): string[] {
  return hand.columns.flatMap((column, c) => {
    const bar = column.findIndex((value, i) => !same(ours.columns[c]![i]!, value));
    return bar < 0 ? [] : [`${ours.label} 열 ${c} 봉 ${bar}: 옮긴 코드 ${ours.columns[c]![bar]}, 손으로 옮긴 코드 ${column[bar]}`];
  });
}

const convert = (pine: string) => convertPine(pine, { analyze: script.analyzeIndicator }).source;
const isComment = (line: string) => line.trimStart().startsWith("#");
const codeLines = (source: string) => source.split("\n").filter((line) => line.trim() !== "" && !isComment(line));
const refusedIn = (source: string): Set<string> =>
  new Set(
    source.split("\n").flatMap((line) => {
      const found = /^\s*#(.*?)\s+←\s*(\S.*)$/.exec(line);
      return found ? [found[1]!.trim()] : [];
    }),
  );

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function isConverted(line: string, source: string): boolean {
  const code = codeLines(source);
  if (line.startsWith("indicator(")) return source.includes("# 지표 이름:");
  if (line.startsWith("bgcolor(")) return code.some((out) => out.startsWith("background("));
  if (line === "else") return code.some((out) => out.trim() === "else:");
  if (line.startsWith("if ")) return code.some((out) => out.trim() === `${line}:`);
  const call = /^(?:\w+\s*=\s*)?(?:plot|hline|plotshape|fill|alertcondition)\(/.test(line);
  if (call) {
    const label = /"([^"]*)"/.exec(line)?.[1];
    return label !== undefined && code.some((out) => out.includes(`"${label}"`));
  }
  const names = /^\[([^\]]+)\]/.exec(line)?.[1]?.split(",") ?? [/^(\w+)\s*(?::=|[-+*/]?=)/.exec(line)?.[1] ?? ""];
  return names.every((name) => name.trim() !== "" && code.some((out) => new RegExp(`(^|[\\s,])${escaped(name.trim())}(_\\d+)?\\s*([-+*/]?=[^=]|,)`).test(out)));
}

describe("옮길 수 있는 파인 예제", () => {
  it("20개이고 두 판을 반씩 쓴다", () => {
    expect(PINE_EXAMPLES).toHaveLength(20);
    expect(PINE_EXAMPLES.filter((one) => one.version === 5)).toHaveLength(10);
  });

  it.each(PINE_EXAMPLES.map((one) => [one.name, one] as const))("%s", (_, one) => {
    const source = convert(one.pine);
    expect(source.split("\n").filter((line) => line.includes("←"))).toEqual([]);
    const ours = drawn(source);
    const hand = drawn(one.hand);
    expect(ours.map((line) => line.kind), source).toEqual(hand.map((line) => line.kind));
    expect(hand.flatMap((line, i) => gapsOf(ours[i]!, line)), source).toEqual([]);
  });
});

describe("다 옮길 수 없는 파인 예제", () => {
  it("10개다", () => {
    expect(REFUSED_PINE_EXAMPLES).toHaveLength(10);
  });

  it.each(REFUSED_PINE_EXAMPLES.map((one) => [one.name, one] as const))("%s", (_, one) => {
    const source = convert(one.pine);
    const refused = refusedIn(source);
    expect.soft(one.refused.filter((line) => !refused.has(line)), source).toEqual([]);
    const statements = one.pine.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("//"));
    expect.soft(statements.filter((line) => !refused.has(line) && !isConverted(line, source)), source).toEqual([]);
    if (codeLines(source).length === 0) return;
    const ours = drawn(source);
    expect.soft(ours.map((line) => line.label).filter((label) => !one.movedLabels.includes(label)), source).toEqual([]);
    const hand = new Map(drawn(one.hand).map((line) => [line.label, line]));
    expect.soft(ours.flatMap((line) => (hand.has(line.label) ? gapsOf(line, hand.get(line.label)!) : [])), source).toEqual([]);
    expect.soft(one.movedLabels.filter((label) => !ours.some((line) => line.label === label)), `옮길 수 있는데 그리지 않음\n${source}`).toEqual([]);
  });
});

describe("배경색과 봉 색", () => {
  const { open, close } = EXAMPLE_BARS;
  const barsWhere = (holds: (bar: number) => boolean) => Array.from(close, (_, bar) => Number(holds(bar)));
  const rising = barsWhere((bar) => close[bar]! > open[bar]!);
  const notRising = rising.map((value) => 1 - value);

  it.each([
    ["bgcolor(close > open ? color.new(color.green, 80) : na)", "background", rising],
    ["barcolor(close > open ? color.green : na)", "bar_color", rising],
    ["bgcolor(close > open ? na : #ff0000)", "background", notRising],
    ["barcolor(close > open ? color.new(color.white, 100) : color.red)", "bar_color", notRising],
    ["bgcolor(close > close[3] ? color.green : na)", "background", barsWhere((bar) => bar >= 3 && close[bar]! > close[bar - 3]!)],
    ["bgcolor(close > close[3] ? na : color.red)", "background", barsWhere((bar) => bar < 3 || close[bar]! <= close[bar - 3]!)],
  ])("%s 은 조건이 맞는 봉만 칠한다", (pine, kind, expected) => {
    expect(new Set(expected)).toEqual(new Set([0, 1]));
    const [paint, ...others] = drawn(convert(`//@version=5\n${pine}`));
    expect(others).toEqual([]);
    expect(paint!.kind).toBe(kind);
    expect(paint!.columns).toEqual([expected]);
  });
});

describe("알림 조건", () => {
  const { open, close } = EXAMPLE_BARS;
  const barsWhere = (holds: (bar: number) => boolean) => Array.from(close, (_, bar) => holds(bar));
  const mean = (bar: number, length: number) => close.slice(bar - length + 1, bar + 1).reduce((sum, value) => sum + value, 0) / length;
  const above = (bar: number) => mean(bar, 3) > mean(bar, 8);

  it.each([
    ["close > open", barsWhere((bar) => close[bar]! > open[bar]!)],
    ["not (close > open)", barsWhere((bar) => close[bar]! <= open[bar]!)],
    ["close > close[3] and close > open", barsWhere((bar) => bar >= 3 && close[bar]! > close[bar - 3]! && close[bar]! > open[bar]!)],
    ["ta.crossover(ta.sma(close, 3), ta.sma(close, 8))", barsWhere((bar) => bar >= 8 && above(bar) && !above(bar - 1))],
  ])("%s 은 파인과 같은 봉에서 참이다", (condition, expected) => {
    expect(new Set(expected)).toEqual(new Set([true, false]));
    const source = convert(`//@version=5\nplot(close, "종가")\nplotshape(close > open, "표시")\nalertcondition(${condition}, "신호", "메시지")`);
    const alerts = drawn(source).filter((line) => line.kind === "alert");
    expect(alerts.map((line) => line.label), source).toEqual(["신호"]);
    expect(alerts[0]!.columns[0]!.map((value) => value === 1), source).toEqual(expected);
  });
});
