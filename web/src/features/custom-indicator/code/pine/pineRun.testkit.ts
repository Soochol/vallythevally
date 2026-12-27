import { parseExpression, PINE, type Expr } from "../expression";
import { pineItems } from "./source";
import { parseStatement, type Parsed } from "./statement";

type Value = number | boolean;

export interface PineBars {
  readonly open: Float64Array;
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  readonly volume: Float64Array;
}

const ARITHMETIC: Readonly<Record<string, (a: number, b: number) => number>> = { "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => (b === 0 ? Number.NaN : a / b) };
const COMPARE: Readonly<Record<string, (a: Value, b: Value) => boolean>> = { "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "==": (a, b) => a === b };

const lineOf = (text: string): Expr => {
  const [item] = pineItems(`x = ${text}`);
  const parsed = item?.kind === "statement" ? parseExpression(item.tokens.slice(2), PINE) : null;
  if (!parsed) throw new Error(text);
  return parsed;
};

const TRUE_RANGE = lineOf("na(close[1]) ? high - low : math.max(high - low, math.abs(high - close[1]), math.abs(low - close[1]))");

export function runPine(source: string, bars: PineBars): Map<string, number[]> {
  const statements = pineItems(source).flatMap((item): Parsed[] => (item.kind === "statement" ? [parseStatement(item)] : []));
  const histories = new Map<string, Value[]>();
  const memories = new Map<Expr, number[]>();
  const plots = new Map<string, number[]>();
  const prices: Record<string, (bar: number) => number> = {
    open: (bar) => bars.open[bar]!,
    high: (bar) => bars.high[bar]!,
    low: (bar) => bars.low[bar]!,
    close: (bar) => bars.close[bar]!,
    volume: (bar) => bars.volume[bar]!,
    hl2: (bar) => (bars.high[bar]! + bars.low[bar]!) / 2,
  };

  for (let bar = 0; bar < bars.close.length; bar += 1) {
    const remember = (node: Expr, value: number) => {
      const memory = memories.get(node) ?? [];
      memory.push(value);
      memories.set(node, memory);
      return memory;
    };
    const number = (node: Expr) => Number(evaluate(node));
    const average = (node: Expr, value: number, length: number) => {
      const window = remember(node, value).slice(-length);
      return window.length < length ? Number.NaN : window.reduce((sum, one) => sum + one, 0) / length;
    };
    const wilder = (node: Expr, value: number, length: number) => {
      const memory = memories.get(node) ?? [];
      memories.set(node, memory);
      if (bar < length) memory.push(value);
      if (bar < length - 1) return Number.NaN;
      if (bar === length - 1) memory.push(memory.reduce((sum, one) => sum + one, 0) / length);
      else memory.push((memory.at(-1)! * (length - 1) + value) / length);
      return memory.at(-1)!;
    };
    const called = (node: Expr & { kind: "call" }): Value => {
      const name = node.callee.kind === "name" ? node.callee.name : "";
      const args = node.args.map((arg) => arg.value);
      switch (name) {
        case "na":
          return Number.isNaN(evaluate(args[0]!));
        case "nz": {
          const value = number(args[0]!);
          return Number.isNaN(value) ? (args[1] ? number(args[1]) : 0) : value;
        }
        case "math.max":
          return Math.max(...args.map(number));
        case "math.min":
          return Math.min(...args.map(number));
        case "math.abs":
          return Math.abs(number(args[0]!));
        case "ta.sma":
          return average(node, number(args[0]!), number(args[1]!));
        case "ta.atr":
          return wilder(node, number(TRUE_RANGE), number(args[0]!));
        default:
          throw new Error(name);
      }
    };
    const evaluate = (node: Expr): Value => {
      switch (node.kind) {
        case "number":
          return Number(node.text);
        case "name": {
          if (node.name === "na") return Number.NaN;
          if (node.name === "true" || node.name === "false") return node.name === "true";
          const history = histories.get(node.name);
          return history ? history[bar]! : prices[node.name]!(bar);
        }
        case "unary":
          return node.op === "not" ? evaluate(node.operand) !== true : -number(node.operand);
        case "binary": {
          const [left, right] = [evaluate(node.left), evaluate(node.right)];
          if (node.op === "and") return left === true && right === true;
          if (node.op === "or") return left === true || right === true;
          return ARITHMETIC[node.op]!(Number(left), Number(right));
        }
        case "compare": {
          const [left, right] = [evaluate(node.first), evaluate(node.rest[0]!.operand)];
          return COMPARE[node.rest[0]!.op]!(left, right);
        }
        case "conditional": {
          const [test, then, otherwise] = [evaluate(node.test), evaluate(node.then), evaluate(node.otherwise)];
          return test === true ? then : otherwise;
        }
        case "subscript": {
          const name = node.value.kind === "name" ? node.value.name : "";
          const from = bar - number(node.index);
          const history = histories.get(name);
          if (from < 0) return Number.NaN;
          return history ? history[from]! : prices[name]!(from);
        }
        case "call":
          return called(node);
        default:
          throw new Error(node.kind);
      }
    };

    const execute = (parsed: Parsed): void => {
      if (parsed.kind === "branch") {
        parsed.arms.find(({ test }) => test === null || evaluate(test) === true)?.body.forEach((step) => execute(step.parsed));
      } else if (parsed.kind === "declare") {
        const history = histories.get(parsed.target) ?? [];
        histories.set(parsed.target, history);
        const kept = parsed.persists && bar > 0;
        const value = kept ? history[bar - 1]! : evaluate(parsed.value);
        history[bar] = parsed.op === "=" || parsed.op === ":=" ? value : ARITHMETIC[parsed.op.slice(0, -1)]!(Number(history[bar]), Number(value));
      } else if (parsed.kind === "call" && parsed.name === "plot") {
        const [series, title] = parsed.call.args.map((arg) => arg.value);
        const label = title?.kind === "string" ? title.text.slice(1, -1) : "";
        plots.set(label, [...(plots.get(label) ?? []), Number(evaluate(series!))]);
      } else {
        throw new Error(parsed.kind === "refused" ? parsed.reason : parsed.kind);
      }
    };
    statements.forEach(execute);
  }
  return plots;
}
