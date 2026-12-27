import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { withoutBitwise } from "./bitwise";
import { OURS, parseExpression, type Expr, type ExprToken } from "./expression";
import { fixFor } from "./fix";
import { isCode, tokenize } from "./lexer";
import { PINE_PAIRS } from "./pine/pairs";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const firstError = (source: string) => {
  const analysis = script.analyzeIndicator(source);
  return analysis.ok ? null : analysis.diagnostics[0]!;
};
const fixOf = (source: string) => {
  const error = firstError(source);
  return error ? fixFor(source, error) : null;
};
const fixed = (source: string) => fixOf(source)?.source ?? null;

const WORDS: Readonly<Record<string, string>> = { "&": "and", "|": "or", "~": "not" };
const word = (op: string) => WORDS[op] ?? op;

function grouped(node: Expr): string {
  switch (node.kind) {
    case "name":
      return node.name;
    case "number":
    case "string":
    case "color":
      return node.text;
    case "unary":
      return `(${word(node.op)} ${grouped(node.operand)})`;
    case "binary":
      return `(${grouped(node.left)} ${word(node.op)} ${grouped(node.right)})`;
    case "compare":
      return `(${grouped(node.first)} ${node.rest.map((part) => `${part.op} ${grouped(part.operand)}`).join(" ")})`;
    case "conditional":
      return `(${grouped(node.then)} if ${grouped(node.test)} else ${grouped(node.otherwise)})`;
    case "call":
      return `${grouped(node.callee)}(${node.args.map((arg) => `${arg.name ?? ""}=${grouped(arg.value)}`).join(", ")})`;
    case "subscript":
      return `${grouped(node.value)}[${grouped(node.index)}]`;
    case "member":
      return `${grouped(node.value)}.${node.name}`;
    case "list":
      return `[${node.items.map(grouped).join(", ")}]`;
  }
}

const tree = (expression: string) => parseExpression(tokenize(expression).filter(isCode) as ExprToken[], OURS);

function randomExpression(random: () => number, depth: number): string {
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  if (depth <= 0 || random() < 0.3) return pick(["a", "b", "c", "a[1]", "f(b)"]);
  const next = () => randomExpression(random, depth - 1);
  const shapes = [
    () => `${next()} ${pick(["&", "&", "|", "|", "and", "or", "==", "<", "+", "*", "^", "**"])} ${next()}`,
    () => `${next()}${pick(["&", "|"])}${next()}`,
    () => `~${next()}`,
    () => `not ${next()}`,
    () => `-${next()}`,
    () => `(${next()})`,
    () => `${next()} if ${next()} else ${next()}`,
  ];
  return pick(shapes)();
}

describe("지난 값을 괄호로 부른 코드", () => {
  it.each([
    ['plot(close(1), "a")', 'plot(close[1], "a")', "고치기 → close[1]"],
    ['plot(open(1), "a")', 'plot(open[1], "a")', "고치기 → open[1]"],
    ['plot(hl2 (2,), "a")', 'plot(hl2 [2], "a")', "고치기 → hl2[2]"],
    ['이평 = sma(close, 5)\nplot(이평(3), "a")', '이평 = sma(close, 5)\nplot(이평[3], "a")', "고치기 → 이평[3]"],
  ])("%s", (source, expected, label) => {
    expect(fixOf(source)).toEqual({ label, source: expected });
    expect(firstError(expected)).toBeNull();
  });

  it("값이 하나가 아니면 고치지 않는다", () => {
    expect(fixOf('plot(close(1, 2), "a")')).toBeNull();
    expect(fixOf('plot(close(), "a")')).toBeNull();
  });
});

describe("비트 연산 기호", () => {
  it.each([
    ["(a > b) & (c > d)", "(a > b) and (c > d)"],
    ["a and b | c", "a and (b or c)"],
    ["~a == b", "(not a) == b"],
    ["not a | b", "not (a or b)"],
    ["a > b & c > d", "a > (b and c) > d"],
    ["~a & b", "not a and b"],
    ["a & b | c", "a and b or c"],
    ["a | b & c", "a or b and c"],
    ["a&b&c", "a and b and c"],
    ["a and b & c", "a and (b and c)"],
    ["(a | b) & c", "(a or b) and c"],
    ["~~a", "not not a"],
    ["~(a == b)", "not (a == b)"],
    ["-~a", "-(not a)"],
    ["a ** ~b", "a ** (not b)"],
    ["a + b & c", "a + b and c"],
    ["a if b & c else ~d", "a if b and c else not d"],
    ["f(a | b, label=~c)", "f(a or b, label=not c)"],
  ])("%s → %s", (source, expected) => {
    const wrapped = `x = ${source}`;
    expect(withoutBitwise(wrapped, wrapped.length)).toBe(`x = ${expected}`);
    expect(grouped(tree(expected)!)).toBe(grouped(tree(source)!));
  });

  it("무작위 식에서도 파이썬의 묶음이 그대로다", () => {
    let seed = 20261227;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let checked = 0;
    for (let i = 0; i < 4000; i += 1) {
      const source = randomExpression(random, 4);
      const before = tree(source);
      if (!before || !/[&|~]/.test(source)) continue;
      const after = withoutBitwise(`x = ${source}`, 0)!.slice(4);
      expect(after, source).not.toMatch(/[&|~]/);
      const parsed = tree(after);
      expect(parsed, `${source} → ${after}`).not.toBeNull();
      expect(grouped(parsed!), `${source} → ${after}`).toBe(grouped(before));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("오류가 난 자리의 기호를 단추 이름에 쓰고 고친 코드는 통과한다", () => {
    const source = 'up = close > open\nbig = volume > 0\nmark(up & ~big | up, "a")';
    expect(fixOf(source)).toEqual({ label: "고치기 → and", source: 'up = close > open\nbig = volume > 0\nmark(up and not big or up, "a")' });
    expect(firstError(fixed(source)!)).toBeNull();
  });

  it("줄바꿈과 주석을 그대로 두고 그 논리 줄만 고친다", () => {
    const source = 'mark((close > open) & # 오름\n     (volume > 0), "a")\nmark(~(close > open), "b")';
    expect(fixed(source)).toBe('mark((close > open) and # 오름\n     (volume > 0), "a")\nmark(~(close > open), "b")');
  });

  it("읽지 못하는 줄은 고치지 않는다", () => {
    expect(fixOf("x = close > 1\nx &= close > 2\nmark(x, \"a\")")).toBeNull();
    expect(withoutBitwise("x = a & ", 0)).toBeNull();
  });
});

const PINE_CALLS: Readonly<Record<string, string>> = {
  "ta.sma": "ta.sma(close, 20)", "ta.wma": "ta.wma(close, 20)", "ta.ema": "ta.ema(close, 20)", "ta.rsi": "ta.rsi(close, 14)", "ta.atr": "ta.atr(14)",
  "ta.highest": "ta.highest(10)", "ta.lowest": "ta.lowest(low, 10)", "ta.change": "ta.change(close)", "ta.mom": "ta.mom(close, 10)", "ta.roc": "ta.roc(close, 10)",
  "ta.crossover": "ta.crossover(close, open)", "ta.crossunder": "ta.crossunder(close, open)", "ta.cross": "ta.cross(close, open)",
  "ta.rising": "ta.rising(close, 3)", "ta.falling": "ta.falling(close, 3)", "ta.barssince": "ta.barssince(close > open)", "ta.cum": "ta.cum(volume)",
  "ta.stdev": "ta.stdev(close, 20)", "ta.correlation": "ta.correlation(close, volume, 20)", "ta.vwma": "ta.vwma(close, 20)", "ta.vwap": "ta.vwap(close)",
  "ta.tr": "ta.tr", "ta.stoch": "ta.stoch(close, high, low, 14)", "ta.sar": "ta.sar(0.02, 0.02, 0.2)",
  "ta.bb": "ta.bb(close, 20, 2)", "ta.kc": "ta.kc(close, 20, 1.5)", "ta.macd": "ta.macd(close, 12, 26, 9)", "ta.supertrend": "ta.supertrend(3, 10)", "ta.dmi": "ta.dmi(14, 14)",
  "ta.cci": "ta.cci(hlc3, 20)", "ta.mfi": "ta.mfi(hlc3, 14)", "ta.wpr": "ta.wpr(14)", "ta.obv": "ta.obv",
  "math.round": "math.round(close, 1)", "math.abs": "math.abs(close - open)", "math.max": "math.max(open, close, high)", "math.min": "math.min(open, close)",
  "math.sqrt": "math.sqrt(close)", "math.log": "math.log(close)", "math.sum": "math.sum(volume, 20)", "math.pow": "math.pow(close, 2)",
  "math.floor": "math.floor(close / 100)", "math.ceil": "math.ceil(close / 100)", "math.avg": "math.avg(open, close)",
  nz: "nz(close[1])", na: "na(close[1])", "input.int": 'input.int(14, "길이")', "input.float": "input.float(2.0)",
};
const TUPLES: Readonly<Record<string, number>> = { "ta.bb": 3, "ta.kc": 3, "ta.macd": 3, "ta.supertrend": 2, "ta.dmi": 3 };

function usingPine(name: string): string {
  const call = PINE_CALLS[name]!;
  const count = TUPLES[name];
  if (count) return `${["p", "q", "r"].slice(0, count).join(", ")} = ${call}\nplot(p, "a")`;
  const condition = ["ta.crossover", "ta.crossunder", "ta.cross", "ta.rising", "ta.falling", "na"].includes(name);
  return condition ? `mark(${call}, "a")` : `plot(${call}, "a")`;
}

describe("파인 이름", () => {
  it("짝 맞춘 이름마다 예시가 있다", () => {
    expect(Object.keys(PINE_CALLS).sort()).toEqual([...PINE_PAIRS.keys()].sort());
  });

  it.each([...PINE_PAIRS.keys()])("%s", (name) => {
    const source = usingPine(name);
    const fix = fixOf(source);
    expect(fix?.label).toBe(`고치기 → ${PINE_PAIRS.get(name)!.ours}`);
    expect(firstError(fix!.source), fix!.source).toBeNull();
    const differs = PINE_PAIRS.get(name)!.differs;
    if (differs !== null) expect(fix!.source).toContain(`파인과 다름: ${differs}`);
  });

  it.each([
    ['plot(ta.sma(close, 20), "a")', 'plot(sma(close, 20), "a")'],
    ['plot(10 / ta.vwap(close), "a")', 'plot(10 / (cum_day(close * volume) / cum_day(volume)), "a")'],
    ['plot(ta.sma(math.abs(close - open), 5), "a")', 'plot(sma(abs(close - open), 5), "a")'],
    ['u, m, l = ta.bb(close, 20, 2)\nplot(u)', 'm, u, l = bb(close, 20, 2)\nplot(u)'],
    ['_, s, _ = ta.macd(close, 12, 26, 9)\nplot(s)', 's = macd_signal(close, 12, 26, 9)  # 파인과 다름'],
    ['line, side = ta.supertrend(3, 10)\nplot(line)', 'line = supertrend(10, 3) # 파인과 다름'],
    ['plot(math.max(ta.sma(close, 5),\n  open), "a")', 'plot(max(sma(close, 5), open), "a")'],
  ])("%s", (source, expected) => {
    const result = fixed(source)!;
    expect(result.startsWith(expected.split("  # ")[0]!.split(" # ")[0]!), result).toBe(true);
    expect(firstError(result), result).toBeNull();
  });

  it("계산이 다른 줄은 끝에 적고 있던 주석에 잇는다", () => {
    expect(fixed('plot(ta.ema(close, 20), "a")  # 지수')).toBe(`plot(ema(close, 20), "a")  # 지수 · 파인과 다름: ${PINE_PAIRS.get("ta.ema")!.differs}`);
    expect(fixed('plot(ta.ema(close, 20), "a")')).toBe(`plot(ema(close, 20), "a") # 파인과 다름: ${PINE_PAIRS.get("ta.ema")!.differs}`);
  });

  it("내가 만든 이름은 빈 봉이 섞일 수 있다고 본다", () => {
    expect(fixed('x = close / volume\nplot(ta.sma(x, 5), "a")')).toContain("값이 없는 봉이 섞이면");
  });

  it("옮길 수 없는 모양은 고치지 않는다", () => {
    for (const source of [
      'plot(ta.stdev(close, 20, false), "a")',
      'plot(ta.rma(close, 20), "a")',
      'x = ta.macd(close, 12, 26, 9)\nplot(x)',
      'a, b = ta.macd(close, 12, 26, 9)\nplot(a)',
      'plot(ta.cci(close, 20), "a")',
      'plot(ta.sma(close, length=20, extra=1), "a")',
      'plot(ta.sma(close > 1 ? 1 : 0, 20), "a")',
    ]) {
      expect(fixOf(source), source).toBeNull();
    }
  });

  it("`na`와 `nz`는 같은 이름의 변수가 있어도 봉 수로 읽지 않는다", () => {
    expect(fixed("na = log(0)\nx = close[1]\ny = na(x)")).toBe("na = log(0)\nx = close[1]\ny = not defined(x)");
    expect(fixed("nz = 3\nx = close[1]\ny = nz(x)")).toBe("nz = 3\nx = close[1]\ny = x if defined(x) else 0");
    expect(fixOf("na = log(0)\ny = na(close > open)")?.label ?? "").not.toContain("na[");
  });

  it("겹친 `nz`가 지나치게 길어지면 고치기를 내지 않는다", () => {
    expect(fixOf(`plot(${"nz(".repeat(20)}close${")".repeat(20)}, "a")`)).toBeNull();
  });
});
