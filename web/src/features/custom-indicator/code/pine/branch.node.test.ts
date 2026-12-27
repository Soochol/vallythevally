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
const code = (source: string) => source.split("\n").filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#")).map((line) => line.split("  # ")[0]!);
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
  const { source, refusedLines, differingLines } = convert(...lines);
  expect([refusedLines, differingLines], source).toEqual([0, 0]);
  const ours = plotted(source);
  const theirs = runPine(lines.join("\n"), EXAMPLE_BARS);
  expect([...ours.keys()].sort()).toEqual([...theirs.keys()].sort());
  for (const [label, values] of theirs) expectSame(ours.get(label)!, values, `${label}\n${source}`);
  return source;
}

const TREND_AND_STOP = [
  "band = ta.atr(10) * 3.0",
  "var int trend = 1",
  "var float stop = na",
  "if na(stop)",
  "    stop := close - nz(band)",
  "else if trend == 1",
  "    stop := math.max(stop, close - nz(band))",
  "    if close < stop",
  "        trend := -1",
  "        stop := close + nz(band)",
  "else",
  "    stop := math.min(stop, close + nz(band))",
  "    if close > stop",
  "        trend := 1",
  "        stop := close - nz(band)",
  'plot(stop, "멈춤")',
  'plot(trend, "방향")',
];

function stopByHand(): { stop: number[]; trend: number[] } {
  const { high, low, close } = EXAMPLE_BARS;
  const band = plotted('plot(atr(10) * 3, "폭")').get("폭")!.map((value) => (Number.isNaN(value) ? 0 : value));
  const stops: number[] = [];
  const trends: number[] = [];
  let trend = 1;
  let stop = Number.NaN;
  for (let bar = 0; bar < high.length && bar < low.length; bar += 1) {
    const [price, width] = [close[bar]!, band[bar]!];
    if (Number.isNaN(stop)) stop = price - width;
    else {
      stop = trend === 1 ? Math.max(stop, price - width) : Math.min(stop, price + width);
      const crossed = trend === 1 ? price < stop : price > stop;
      if (crossed) {
        trend = -trend;
        stop = price - trend * width;
      }
    }
    stops.push(stop);
    trends.push(trend);
  }
  return { stop: stops, trend: trends };
}

describe("if 블록에서 값을 바꾸는 파인 코드", () => {
  it("if·else if·else가 if·elif·else가 되고 주석도 따라간다", () => {
    const out = convert("signal = 0 // 신호", "// 고르기", "if close > open // 오름", "    // 안쪽", "    signal := 1 // 하나", "", "else if close < open", "    signal := -1", "// 나머지", "else", "    signal := 0", 'plot(signal, "신호")');
    expect(out.source.split("\n")).toEqual([
      "#@version=5", "signal = 0  # 신호", "# 고르기", "if close > open:  # 오름", "    # 안쪽", "    signal = 1  # 하나", "elif close < open:", "    signal = -1", "# 나머지", "else:", "    signal = 0", 'plot(signal, "신호")',
    ]);
    expect([out.movedLines, out.refusedLines, out.differingLines]).toEqual([8, 0, 0]);
    expect(script.analyzeIndicator(out.source).ok).toBe(true);
  });

  it("추세 방향과 멈춤 가격이 봉마다 돌린 파인과도, 손으로 이어 계산한 값과도 같다", () => {
    const source = expectAsPine(...TREND_AND_STOP);
    const ours = plotted(source);
    const hand = stopByHand();
    expect(new Set(hand.trend)).toEqual(new Set([1, -1]));
    expectSame(ours.get("멈춤")!, hand.stop, source);
    expectSame(ours.get("방향")!, hand.trend, source);
    expect(code(source)).toContain("for bar in bars:");
  });

  it("비운 값으로 시작한 멈춤 가격도 가격 축에 그린다", () => {
    const analysis = script.analyzeIndicator(convert(...TREND_AND_STOP).source);
    expect(analysis.ok && analysis.indicator.plots.map(({ label, scale }) => [label, scale])).toEqual([["멈춤", "price"], ["방향", "other"]]);
  });

  it("바깥 코드가 na를 다른 값으로 쓰고 있어도 빈 값과 견주는 조건은 거짓이다", () => {
    const pine = "//@version=5\nfloat a = na\nx = 0.0\nif a < 0.5\n    x := 1\nelse\n    x := 2\nplot(x, \"a\")";
    const { source } = convertPine(pine, { analyze: script.analyzeIndicator, takenNames: new Set(["na"]) });
    expect(code(source)).toContain("a = na_2");
    expect(new Set(plotted(`na = log(0)\n${source}`).get("a"))).toEqual(new Set([2]));
  });

  it("모든 갈래가 담는 var는 봉 반복 묶음을 만들지 않는다", () => {
    const source = expectAsPine("var x = 0.0", "if close > open", "    x := high", "else", "    x := low", 'plot(ta.sma(x, 3), "a")');
    expect(source).not.toContain("in bars:");
  });

  it.each([
    ["한 갈래만 바꾸기", ["x = close", "if close > open", "    x := high", 'plot(x, "a")']],
    ["var를 한 갈래에서만 바꾸기", ["var x = 0.0", "if close > open", "    x := close", 'plot(x, "a")']],
    ["차례로 바꾸는 두 블록", ["var x = 0.0", "if close > open", "    x := x + 1", "if x > 3", "    x := 0", 'plot(x, "a")']],
    ["갈래 안에서 바꾼 값을 이어 읽기", ["x = close", "y = open", "if close > open", "    x := high", "    y := x * 2", "    x += y", 'plot(x, "a")', 'plot(y, "b")']],
    ["갈래마다 다른 이름", ["var a = 0.0", "var b = 0.0", "if close > open", "    a := b + 1", "else", "    b := a * 0.5", 'plot(a, "a")', 'plot(b, "b")']],
    ["x[1]로 잇기", ["x = 0.0", "if close > open", "    x := nz(x[1]) + 1", 'plot(x, "a")']],
    ["조건이 앞 봉 값", ["var x = 0.0", "if close > nz(x[1])", "    x := close", "else if x > open", "    x := x * 0.99", 'plot(x, "a")']],
    ["참거짓 상태", ["var on = false", "if close > high[1]", "    on := true", "else if close < low[1]", "    on := false", 'plot(on ? 1 : 0, "a")']],
    ["비우기", ["var float x = na", "if close > high[1]", "    x := low", "else if close < open", "    x := na", 'plot(x, "a")']],
    ["늘 비어 있는 값과 견주는 조건은 거짓", ["float a = na", "x = 0.0", "if a < 0.5", "    x := 1", "else", "    x := 2", 'plot(x, "a")']],
    ["비어 있는 조건은 거짓", ["m = ta.sma(close, 20)", "x = 0.0", "if close > m", "    x := 1", "else", "    x := 2", 'plot(x, "a")']],
    ["묶음 뒤에서 여러 봉 함수에 넣기", ["var x = 0.0", "if close > open", "    x += 1", 'plot(ta.sma(x, 5), "a")', 'plot(x[3], "b")']],
    ["이어지지 않는 값의 지난 봉", ["x = close", "if close > open", "    x := open", 'plot(x[1], "a")']],
    ["이름이 우리 함수와 겹침", ["sma = close", "if close > open", "    sma := open", 'plot(sma, "a")']],
    ["여러 줄에 걸친 조건과 식", ["x = close", "if close > open and", "     close > low", "    x := math.max(high,", "         close) +", "         1", 'plot(x, "a")']],
    ["탭으로 들여쓴 겹친 블록", ["x = close", "if close > open", "\tif close > high[1]", "\t\tx := high", "\telse", "\t\tx := low", 'plot(x, "a")']],
    ["조건에 고르는 식", ["x = close", "if close > open ? high > close : low < close", "    x := 0", 'plot(x, "a")']],
  ])("%s", (_, lines) => {
    expectAsPine(...lines);
  });

  it.each([
    ["갈래 안의 여러 봉 함수", ["x = close", "if close > open", "    x := ta.sma(close, 3)"], "    x = sma(close, 3)"],
    ["뒤 갈래의 조건", ["x = close", "if close > open", "    x := open", "else if ta.crossover(close, high[1])", "    x := low"], "elif cross_up("],
    ["식의 앞 값", ["x = close", "if close > open", "    x := (close + open)[1]"], "    x = (close + open)[1]"],
  ])("파인이 고른 갈래만 계산해 값이 다를 수 있으면 알린다: %s", (_, lines, moved) => {
    const out = convert(...lines, "plot(x)");
    expect(out.source.split("\n").find((line) => line.startsWith(moved)), out.source).toContain("파인은 고른 쪽만 계산해 값이 다를 수 있습니다");
    expect([out.refusedLines, out.differingLines]).toEqual([0, 1]);
  });

  it("맨 앞 조건과 이름의 지난 값은 다르다고 알리지 않는다", () => {
    expect(convert("x = close", "if ta.crossover(close, ta.sma(close, 5))", "    x := x + close[1]", "plot(x)").differingLines).toBe(0);
  });
});

describe("옮길 수 없는 if 블록", () => {
  it.each([
    ["지역 변수", ["    y = close * 2", "    x := y"], 0, "새로 만든 변수"],
    ["지역 var", ["    var y = 0.0", "    x := y"], 0, "새로 만든 변수"],
    ["나눠 받은 지역 변수", ["    [a, b, c] = ta.macd(close, 12, 26, 9)", "    x := a"], 0, "새로 만든 변수"],
    ["그림 객체", ["    x := high", '    label.new(bar_index, high, "위")'], 1, "직접 그리는 함수"],
    ["선 그리기", ["    x := high", "    plot(x)"], 1, "그리거나 알리는"],
    ["매매", ["    x := high", '    strategy.entry("L", strategy.long)'], 1, "매매 함수"],
    ["반복문", ["    for i = 0 to 3", "        x := x + close[i]"], 0, "반복문"],
    ["while", ["    while x > 3", "        x := x - 1"], 0, "반복문"],
    ["switch", ["    switch", "        close > open => x := 1"], 0, "나뉘는 블록"],
    ["if를 값으로 받기", ["    x := if close > low", "        1.0", "    else", "        2.0"], 0, "나뉘는 블록"],
    ["짝 없는 함수", ["    x := ta.rma(close, 3)"], 0, "`ta.rma`"],
    ["한 줄에 여러 문장", ["    x := 1, x := 2"], 0, "여러 문장"],
    ["배열", ["    x := 1", "    array.push(x, close)"], 1, "배열"],
    ["겹친 블록 안의 지역 변수", ["    if close > low", "        z = 1", "        x := z"], 1, "새로 만든 변수"],
    ["깊이가 어긋난 줄", ["    x := 1", "            x := 2"], 0, "읽지 못한"],
    ["식의 결과만 있는 줄", ["    x := 1", "    x"], 1, "결과를 쓰지 않는"],
  ])("%s", (_, body, at, reason) => {
    const out = convert("x = close", "if close > open", ...body, 'plot(x, "끝")', 'plot(close, "종가")');
    expect(reasonOf(out.source, body[at]!), out.source).toContain(reason);
    expect(reasonOf(out.source, "if close > open")).toContain("블록 안에 옮길 수 없는 줄이 있어");
    expect(reasonOf(out.source, 'plot(x, "끝")')).toContain("`x`");
    expect(code(out.source)).toEqual(["x = close", 'plot(close, "종가")']);
    expect([...plotted(out.source).keys()]).toEqual(["종가"]);
  });

  it.each([
    ["조건을 읽지 못함", ["if close >", "    x := 1"], "읽지 못한"],
    ["조건에 옮길 수 없는 값", ["if barstate.isconfirmed", "    x := 1"], "barstate"],
    ["조건이 숫자", ["if close", "    x := 1"], "참거짓"],
    ["위에서 만들지 않은 이름", ["if close > open", "    fresh := 1"], "블록 안에"],
  ])("%s", (_, block, reason) => {
    const out = convert("x = close", ...block, 'plot(close, "종가")');
    expect(reasonOf(out.source, block[0]!), out.source).toContain(reason);
    expect(code(out.source)).toEqual(["x = close", 'plot(close, "종가")']);
  });

  it("블록에서 바꾸는 줄을 옮기지 못하면 var의 처음 값도 남긴다", () => {
    const out = convert("var x = 0.0", "if close > open", "    x := close", '    label.new(bar_index, high, "위")', 'plot(x, "끝")', 'plot(close, "종가")');
    expect(reasonOf(out.source, "var x = 0.0")).toContain("아래에서 `x`를 바꾸는 줄");
    expect([...plotted(out.source).keys()]).toEqual(["종가"]);
  });

  it("블록이 함께 바꾸는 다른 값의 줄을 옮기지 못하면 블록도 남긴다", () => {
    const out = convert("a = close", "var b = 0.0", 'plot(b, "중간")', "if b > close", "    a := open", "else", "    b := close", "a := ta.sma(nz(a[1]), 3)", 'plot(b, "끝")', 'plot(close, "종가")');
    expect(reasonOf(out.source, "if b > close"), out.source).toContain("함께 이어 계산하는 `a`");
    expect([...plotted(out.source).keys()]).toEqual(["종가"]);
  });

  it("이어 쓰는 값을 블록 안에서 여러 봉 함수에 넣으면 그 줄에 이유를 적는다", () => {
    const out = convert("var x = 0.0", "if close > open", "    x := x + 1", "else", "    x := ta.sma(x, 3)", 'plot(x, "끝")', 'plot(close, "종가")');
    expect(reasonOf(out.source, "    x := ta.sma(x, 3)")).toContain("여러 봉을 보는 함수");
    expect(reasonOf(out.source, "    x := x + 1")).toContain("블록 안에 옮길 수 없는 줄이 있어");
    expect([...plotted(out.source).keys()]).toEqual(["종가"]);
  });
});

describe("if 블록이 많은 긴 코드", () => {
  const filled = (lineOf: (i: number) => string) => {
    let text = "x = close\n";
    for (let i = 0; text.length < 31 * 1024; i += 1) text += `${lineOf(i)}\n`;
    return text;
  };
  it.each([
    ["블록이 많음", filled((i) => `var v${i} = 0.0\nif close > open\n    v${i} := v${i} + 1`)],
    ["else if가 김", filled((i) => (i === 0 ? "if close > 0\n    x := 0" : `else if close > ${i}\n    x := ${i}`))],
    ["깊이 겹침", filled((i) => (i < 120 ? `${"    ".repeat(i)}if close > ${i}` : `${"    ".repeat(120)}x := ${i}`))],
    ["옮길 수 없는 블록이 많음", filled((i) => `var v${i} = 0.0\nif close > open\n    v${i} := ta.rma(close, 3)`)],
  ])("%s: 곧바로 끝난다", (_, text) => {
    const started = performance.now();
    convertPine(text, { analyze: script.analyzeIndicator });
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe("무작위 if 블록", () => {
  function randomPine(seed: number): string[] {
    let state = seed * 7919 + 13;
    const pick = (count: number) => {
      state = (state * 16807) % 2147483647;
      return state % count;
    };
    const names = ["a", "b", "c"];
    const name = () => names[pick(names.length)]!;
    const operand = () => ["close", "open", "high[1]", "0.5", name(), name(), `nz(${name()}[1])`, `nz(${name()}[2], close)`][pick(8)]!;
    const value = () => {
      const [x, y] = [operand(), operand()];
      return [x, `${x} * 0.5 + ${y} * 0.25`, `(${x} > ${y} ? ${y} : ${x})`, `math.max(nz(${x}), nz(${y}))`, "na", pick(8) === 0 ? `ta.sma(${x}, 3)` : y][pick(6)]!;
    };
    const test = () => [`${operand()} > ${operand()}`, `na(${name()})`, `${operand()} < ${operand()} and close > open`, `not (${operand()} > ${operand()})`][pick(4)]!;
    const block = (depth: number): string[] => {
      const pad = "    ".repeat(depth);
      const body = () => Array.from({ length: 1 + pick(2) }, () => (depth < 2 && pick(4) === 0 ? block(depth + 1) : [`${pad}    ${name()} ${pick(5) === 0 ? "+=" : ":="} ${value()}`])).flat();
      const lines = [`${pad}if ${test()}`, ...body()];
      for (let i = pick(3); i > 0; i -= 1) lines.push(`${pad}else if ${test()}`, ...body());
      return pick(2) === 0 ? lines : [...lines, `${pad}else`, ...body()];
    };
    const lines = names.map((each) => (pick(3) > 0 ? `var float ${each} = ${["0.0", "na", "close"][pick(3)]!}` : `float ${each} = ${["0.0", "close", "high - low"][pick(3)]!}`));
    for (let i = 0; i < 3; i += 1) lines.push(...[() => block(0), () => block(0), () => [`${name()} := ${value()}`], () => [`plot(${name()}, "중간 ${i}")`]][pick(4)]!());
    return [...lines, ...names.map((each) => `plot(${each}, "${each}")`)];
  }

  it("다르다고 알리지 않은 코드에서 옮긴 선은 모두 봉마다 돌린 파인과 같다", () => {
    const seen = { blocks: 0, loops: 0, compared: 0 };
    for (let seed = 1; seed <= 2500; seed += 1) {
      const lines = randomPine(seed);
      const { source, differingLines } = convert(...lines);
      if (differingLines > 0 || !code(source).some((line) => line.startsWith("plot("))) continue;
      const theirs = runPine(lines.join("\n"), EXAMPLE_BARS);
      for (const [label, values] of plotted(source)) {
        expectSame(values, theirs.get(label)!, `${seed} ${label}\n${lines.join("\n")}\n---\n${source}`);
        seen.compared += 1;
      }
      if (code(source).some((line) => line.trimStart().startsWith("if "))) seen.blocks += 1;
      if (source.includes(" in bars:")) seen.loops += 1;
    }
    expect(seen.blocks).toBeGreaterThan(400);
    expect(seen.loops).toBeGreaterThan(300);
    expect(seen.compared).toBeGreaterThan(1200);
  }, 60_000);
});
