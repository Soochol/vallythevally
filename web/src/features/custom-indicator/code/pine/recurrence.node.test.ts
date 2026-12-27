import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { customOutputs } from "../../../../chart/indicators/custom";
import init, * as script from "../../../../wasm/script/script.js";
import { EXAMPLE_BARS } from "../../dictionary/exampleBars";
import { convertPine } from "./convert";
import { runPine } from "./pineRun.testkit";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const convert = (...lines: string[]) => convertPine(["//@version=5", ...lines].join("\n"), { analyze: script.analyzeIndicator });
const code = (source: string) => source.split("\n").filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#")).map((line) => line.split("  # ")[0]);
const reasonOf = (source: string, written: string) => source.split("\n").find((line) => line.startsWith(`# ${written}  ← `))?.split("  ← ")[1];

function plotted(source: string): Map<string, number[]> {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics.map((one) => `${one.line}: ${one.message}`).join(", ")}\n${source}`);
  const { t, open, high, low, close, volume } = EXAMPLE_BARS;
  const run = new script.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, new Float64Array(t.length).fill(Number.NaN), [], new Float64Array(), "D", [], new Uint32Array(), new Float64Array(), new Uint8Array());
  const lines = new Map(customOutputs(analysis.indicator).map((output) => [output.id.replace(/^plot:/, ""), Array.from(run.line(output.column))]));
  run.free();
  return lines;
}

const same = (a: number, b: number) => (Number.isNaN(a) || Number.isNaN(b) ? Number.isNaN(a) && Number.isNaN(b) : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)));

function expectSame(ours: readonly number[], theirs: readonly number[], context: string): void {
  expect(ours).toHaveLength(theirs.length);
  const bar = theirs.findIndex((value, i) => !same(ours[i]!, value));
  expect(bar < 0 ? "같음" : `봉 ${bar}: ${ours[bar]} / ${theirs[bar]}`, context).toBe("같음");
}

function expectAsPine(...lines: string[]): string {
  const { source, refusedLines } = convert(...lines);
  expect(refusedLines, source).toBe(0);
  const ours = plotted(source);
  const theirs = runPine(lines.join("\n"), EXAMPLE_BARS);
  expect([...ours.keys()].sort()).toEqual([...theirs.keys()].sort());
  for (const [label, values] of theirs) expectSame(ours.get(label)!, values, `${label}\n${source}`);
  return source;
}

const BY_REASSIGNING = ["n = 20", "alpha = 2.0 / (n + 1)", "e = 0.0", "e := na(e[1]) ? ta.sma(close, n) : alpha * close + (1 - alpha) * e[1]", 'plot(e, "평균")'];
const BY_VAR = ["n = 20", "alpha = 2.0 / (n + 1)", "seed = ta.sma(close, n)", "var float e = na", "e := na(e) ? seed : alpha * close + (1 - alpha) * e", 'plot(e, "평균")'];

const TREND_BY_REASSIGNING = [
  "atr = ta.atr(10)",
  "upperBand = hl2 + 3.0 * atr",
  "lowerBand = hl2 - 3.0 * atr",
  "prevLower = nz(lowerBand[1], lowerBand)",
  "prevUpper = nz(upperBand[1], upperBand)",
  "lowerBand := lowerBand > prevLower or close[1] < prevLower ? lowerBand : prevLower",
  "upperBand := upperBand < prevUpper or close[1] > prevUpper ? upperBand : prevUpper",
  "int _direction = na",
  "float superTrend = na",
  "prevTrend = superTrend[1]",
  "_direction := na(atr[1]) ? 1 : prevTrend == prevUpper ? (close > upperBand ? -1 : 1) : (close < lowerBand ? 1 : -1)",
  "superTrend := _direction == -1 ? lowerBand : upperBand",
  'plot(superTrend, "선")',
  'plot(_direction, "방향")',
];
const TREND_BY_VAR = [
  "up = hl2 - 3.0 * ta.atr(10)",
  "dn = hl2 + 3.0 * ta.atr(10)",
  "var float lower = na",
  "var float upper = na",
  "var bool rising = false",
  "lower := na(lower) or up > lower or close[1] < lower ? up : lower",
  "upper := na(upper) or dn < upper or close[1] > upper ? dn : upper",
  "rising := rising ? close >= lower : close > upper",
  'plot(rising ? lower : upper, "선")',
  'plot(rising ? -1 : 1, "방향")',
];

describe("앞 봉의 자기 값을 이어 쓰는 파인 코드", () => {
  it.each([["x[1]로 쓴", BY_REASSIGNING], ["var로 쓴", BY_VAR]])("%s 재귀 평균은 내장 ema와 봉마다 같다", (_, lines) => {
    const ours = plotted(expectAsPine(...lines)).get("평균")!;
    expect(ours.filter(Number.isFinite).length).toBeGreaterThan(200);
    expectSame(ours, plotted('plot(ema(close, 20), "평균")').get("평균")!, "ema");
  });

  it.each([["x[1]로 쓴", TREND_BY_REASSIGNING], ["var로 쓴", TREND_BY_VAR]])("%s 슈퍼트렌드는 내장 supertrend와 봉마다 같다", (_, lines) => {
    const ours = plotted(expectAsPine(...lines));
    const builtin = plotted('plot(supertrend(10, 3), "선")\nplot(-1 if supertrend_up(10, 3) else 1, "방향")');
    expect(new Set(ours.get("방향"))).toEqual(new Set([1, -1]));
    expectSame(ours.get("선")!, builtin.get("선")!, "supertrend");
    expectSame(ours.get("방향")!, builtin.get("방향")!, "supertrend_up");
  });

  it("var는 묶음 앞의 처음 값이 되고 다시 담는 줄만 묶음에 들어간다", () => {
    const out = convert("// 처음", "var float total = 0.0 // 합", "avg = ta.sma(close, 3)", "", "// 쌓기", "total += close // 더함", "", 'plot(total, "합")');
    expect(out.source.split("\n")).toEqual(["#@version=5", "# 처음", "total = 0.0  # 합", "avg = sma(close, 3)", "", "for bar in bars:", "    # 쌓기", "    total += close  # 더함", "", 'plot(total, "합")']);
    expect([out.movedLines, out.refusedLines, out.differingLines]).toEqual([4, 0, 0]);
  });

  it("x[1]은 묶음 끝에서 담아 둔 앞 봉 값이다", () => {
    const { source } = convert("x = close", "x := nz(x[1], x) * 0.5 + nz(x[2]) * 0.1 + x * 0.4", "plot(x)");
    expect(code(source)).toEqual([
      "na = log(0)", "x_prev = na", "x_prev2 = na", "for bar in bars:", "    x = close",
      "    x = (x_prev if defined(x_prev) else x) * 0.5 + (x_prev2 if defined(x_prev2) else 0) * 0.1 + x * 0.4",
      "    x_prev2 = x_prev", "    x_prev = x", "plot(x)",
    ]);
  });

  it.each([
    ["서로 물린 두 값", ["var a = 1.0", "var b = 2.0", "a := b * 0.5 + 1", "b := a + b * 0.25", 'plot(a, "a")', 'plot(b, "b")']],
    ["var를 다시 담기 전에 읽는 줄", ["var x = 0.0", "before = x", "x := x + close", 'plot(before, "a")', 'plot(x, "b")']],
    ["var의 첫 봉 x[1]은 처음 값이 아니라 빈 값", ["var x = 5.0", "x := nz(x[1], 100) + 1", 'plot(x, "a")', 'plot(x[1], "b")']],
    ["이어 쓰는 두 값 사이에 낀 줄", ["var x = 0.0", "k = close - open", "x := x * 0.5 + k", "k := x + 1", "k2 = k * 2", 'plot(k2, "a")', 'plot(x, "b")']],
    ["묶음 뒤에서 여러 봉 함수에 넣기", ["var x = 0.0", "x := x * 0.9 + close", 'plot(ta.sma(x, 5), "a")', 'plot(x[3], "b")']],
    ["묶음 안에서 이어지지 않는 값의 여러 봉 함수", ["x = close", "m = ta.sma(x, 3)", "x := nz(x[1]) * 0.5 + nz(m)", 'plot(x, "a")']],
    ["다시 담지 않는 var는 첫 봉 값", ["var first = close", 'plot(first, "a")', 'plot(close - first, "b")']],
    ["참거짓 앞 값", ["var on = false", "on := on ? close > open : close < open", 'plot(on ? 1 : 0, "a")', 'plot(on[1] ? 1 : 0, "b")']],
    ["참거짓의 x[1]", ["on = close > open", "on := on[1] ? close > low : on", 'plot(on ? 1 : 0, "a")']],
    ["뒤 줄에서 만들 값의 앞 봉", ["y = 0.0", "x = close + nz(y[1]) * 0.5", "y := x - open", 'plot(x, "a")', 'plot(y, "b")']],
    ["읽는 줄이 마지막 대입보다 앞", ["var x = 0.0", "p = x[1]", "x := x + 1", "x := x * 0.5", 'plot(p, "a")', 'plot(x, "b")']],
    ["다른 이어 쓰는 값의 첫 봉으로 시작", ["var a = 3.0", "a := a + close", "var b = a", "b := b * 0.5 + a", 'plot(a, "a")', 'plot(b, "b")']],
  ])("%s", (_, lines) => {
    expectAsPine(...lines);
  });

  it("이름이 겹치면 새 이름을 피해 짓는다", () => {
    const source = expectAsPine("bar = close", "x_prev = open", "x = 0.0", "x := nz(x[1]) + bar - x_prev", 'plot(x, "a")');
    expect(code(source)).toContain("for bar_2 in bars:");
    expect(code(source)).toContain("    x_prev_2 = x");
  });
});

describe("옮길 수 없는 재귀식", () => {
  it.each([
    ["세 봉 앞의 자기 값", ["x = 0.0", "x := nz(x[3]) + close"], 1, "두 봉 앞(`x[2]`)까지만"],
    ["몇 봉 앞인지 입력에 달린 자기 값", ['n = input.int(1, "n")', "x = 0.0", "x := nz(x[n]) + close"], 2, "`x[1]`, `x[2]`만"],
    ["식의 앞 값", ["x = 0.0", "x := nz((x + 1)[1]) + close"], 1, "`x[1]`, `x[2]`만"],
    ["여러 봉 평균", ["var x = 0.0", "x := ta.sma(x, 3) + close"], 1, "여러 봉을 보는 함수"],
    ["앞 값의 최고", ["x = 0.0", "x := nz(ta.highest(x[1], 3)) + close"], 1, "여러 봉을 보는 함수"],
    ["교차", ["var x = 0.0", "x := ta.crossover(close, x) ? close : x"], 1, "여러 봉을 보는 함수"],
    ["짝 없는 함수", ["var x = 0.0", "x := x + ta.rma(close, 3)"], 1, "`ta.rma`"],
    ["처음 값이 고리에 걸림", ["var a = 0.0", "a := a + close", "var b = a", "a := a + b", "b := b + a"], 2, "처음 값이"],
    ["조건 블록에서 바꾸는 줄이 거절됨", ["var x = 0.0", "if close > open", "    x := ta.rma(close, 3)"], 0, "아래에서 `x`를 바꾸는 줄"],
    ["중간에 그림", ["x = close", 'plot(x, "중간")', "x := nz(x[1]) + x"], 1, "중간에 쓰는 줄"],
  ])("%s", (_, lines, at, reason) => {
    const out = convert(...lines, 'plot(x, "끝")', 'plot(close, "종가")');
    expect(reasonOf(out.source, lines[at]!), out.source).toContain(reason);
    const drawn = plotted(out.source);
    expect([...drawn.keys()]).toContain("종가");
    expect(drawn.has("끝")).toBe(lines[at]!.startsWith("plot"));
  });
});

describe("재귀식이 섞인 긴 코드", () => {
  it.each([
    ["이어 쓰는 값이 많은 코드", (i: number) => `var v${i} = 0.0\nv${i} := v${i} + close`],
    ["옮길 수 없는 재귀식이 많은 코드", (i: number) => `var v${i} = 0.0\nv${i} := nz(v${i}[3]) + close`],
    ["차례로 물려 거절되는 코드", (i: number) => `var v${i} = 0.0\nv${i} := v${i} + ${i === 0 ? "ta.rma(close, 3)" : `v${i - 1}[1]`}`],
    ["서로 물린 값이 긴 고리", (i: number) => `var v${i} = 0.0\nv${i} := v${i} + ${i === 0 ? "close" : `v${i - 1}`}`],
  ])("%s 32KB도 곧바로 끝난다", (_, lineOf) => {
    let text = "";
    for (let i = 0; text.length < 31 * 1024; i += 1) text += `${lineOf(i)}\n`;
    const started = performance.now();
    convertPine(text, { analyze: script.analyzeIndicator });
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe("무작위 재귀식", () => {
  function randomPine(seed: number): string[] {
    let state = seed * 7919 + 13;
    const pick = (count: number) => {
      state = (state * 16807) % 2147483647;
      return state % count;
    };
    const names = ["a", "b", "c", "d"];
    const declared: string[] = [];
    const operandOf = (depth: number): string => {
      const name = declared.length > 0 ? declared[pick(declared.length)]! : "open";
      const simple = ["close", "open", "high[1]", "0.5", name, name, `nz(${name}[1])`, `nz(${name}[2], close)`, `${name}[1]`];
      if (depth === 0) return simple[pick(simple.length)]!;
      const [x, y] = [operandOf(depth - 1), operandOf(depth - 1)];
      return [`(${x} * 0.5 + ${y} * 0.25)`, `(${x} > ${y} ? ${y} : ${x})`, `(${x} - ${y}) * 0.5`, `math.max(nz(${x}), nz(${y}))`, `(na(${x}) ? close : ${x} * 0.5)`, `ta.sma(${x}, 3)`, x][pick(7)]!;
    };
    const lines: string[] = [];
    for (const name of names) {
      lines.push(pick(2) === 0 ? `var float ${name} = ${["0.0", "na", "close"][pick(3)]!}` : `float ${name} = ${operandOf(1)}`);
      declared.push(name);
      if (pick(3) > 0) lines.push(`${declared[pick(declared.length)]!} := ${operandOf(2)}`);
    }
    for (let i = 0; i < 3; i += 1) lines.push(pick(4) === 0 ? `plot(${declared[pick(4)]!}, "중간 ${i}")` : `${declared[pick(4)]!} := ${operandOf(2)}`);
    return [...lines, ...names.map((name) => `plot(${name}, "${name}")`)];
  }

  it("var를 다시 담는 줄이 거절되면 그 값을 쓰는 앞 줄도 남긴다", () => {
    const out = convert("var c = close", 'plot(c, "중간")', "c := ta.rma(close, 3)", 'plot(close, "종가")');
    expect(reasonOf(out.source, "var c = close")).toContain("아래에서 `c`를 바꾸는 줄");
    expect(reasonOf(out.source, "c := ta.rma(close, 3)")).toContain("`ta.rma`");
    expect([...plotted(out.source).keys()]).toEqual(["종가"]);
  });

  it.each([
    ["앞 봉 값을 읽는 대입", ["a = 0.0", "var b = 0.0", "a := close * 0.5 + b * 0.25", "b := math.min(a, open)", "a := ta.sma(nz(a[2]), 3)", 'plot(b, "b")'], 2, "함께 이어 계산하는 `a`"],
    ["다시 담기 전에 그리는 줄", ["b = close", "var d = 0.0", "b := d + nz(b[1])", 'plot(d, "중간")', "d := high * 0.5", "b := ta.rma(close, 3) + d"], 3, "중간에 쓰는 줄"],
  ])("서로 물린 줄 하나가 거절되면 var의 앞 봉 값에 달린 줄도 남긴다: %s", (_, lines, at, reason) => {
    const { source } = convert(...lines, 'plot(close, "종가")');
    expect(reasonOf(source, lines[at]!), source).toContain(reason);
    expect([...plotted(source).keys()]).toEqual(["종가"]);
  });

  it("옮긴 선은 모두 봉마다 돌린 파인과 같다", () => {
    let looped = 0;
    let compared = 0;
    for (let seed = 1; seed <= 600; seed += 1) {
      const lines = randomPine(seed);
      const { source } = convert(...lines);
      const theirs = runPine(lines.join("\n"), EXAMPLE_BARS);
      const drawn = code(source).some((line) => line!.startsWith("plot(")) ? plotted(source) : new Map<string, number[]>();
      for (const [label, values] of drawn) {
        expectSame(values, theirs.get(label)!, `${seed} ${label}\n${lines.join("\n")}\n---\n${source}`);
        compared += 1;
      }
      if (source.includes(" in bars:")) looped += 1;
    }
    expect(looped).toBeGreaterThan(300);
    expect(compared).toBeGreaterThan(1500);
  }, 60_000);
});
