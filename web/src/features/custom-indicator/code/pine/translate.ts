import { childrenOf, LEVEL, levelOf, type Expr, type ExprArg } from "../expression";
import type { BoundCall, PinePair } from "./call";
import { MISSING_COMPARE, SKIPPED_SIDE, UNPICKED_BRANCH } from "./notes";
import { differs, lagged, merged, operand, refuse, uniqueNotes, worst, wrap, type Note, type Operand } from "./operand";
import { PINE_PAIRS } from "./pairs";

export type PineVersion = 5 | 6 | null;

export interface PineEnv {
  readonly strict: true;
  readonly version: PineVersion;
  name(name: string): Operand;
  missing(): Operand;
  foreign(node: Expr & { kind: "call" }): Operand;
  callable(name: string): void;
  lag(value: Expr, index: Expr): void;
  past(value: Expr, index: Expr): Operand | null;
}

export interface OwnEnv {
  readonly strict: false;
  name(name: string): Operand;
  written(node: Expr): string;
}

export type Env = PineEnv | OwnEnv;

export const usesPine = (node: Expr): boolean => (node.kind === "name" && PINE_PAIRS.has(node.name)) || childrenOf(node).some(usesPine);

export function bindCall(pair: PinePair, name: string, args: readonly ExprArg[], env: Env): BoundCall {
  const bound = new Map<string, Expr>();
  const rest: Expr[] = [];
  let positional = 0;
  for (const arg of args) {
    if (arg.name === null) {
      const param = pair.params[positional];
      positional += 1;
      if (pair.variadic) rest.push(arg.value);
      else if (param !== undefined) bound.set(param, arg.value);
      else if (!pair.ignored) refuse(`\`${name}\`의 인수가 너무 많습니다`);
    } else {
      if (!pair.params.includes(arg.name) && !pair.ignored?.includes(arg.name)) refuse(`\`${name}\`의 \`${arg.name}\` 인수는 옮길 수 없습니다`);
      if (bound.has(arg.name)) refuse(`\`${name}\`의 \`${arg.name}\` 인수가 겹칩니다`);
      bound.set(arg.name, arg.value);
    }
  }
  const done = new Map<Expr, Operand>();
  const translated = (node: Expr) => {
    const value = done.get(node) ?? translate(node, env);
    done.set(node, value);
    return value;
  };
  return {
    name,
    positional,
    has: (param) => bound.has(param),
    expr: (param) => bound.get(param) ?? null,
    value: (param) => translated(bound.get(param) ?? refuse(`\`${name}\`에 \`${param}\` 인수가 없습니다`)),
    optional: (param) => {
      const node = bound.get(param);
      return node ? translated(node) : null;
    },
    values: () => rest.map(translated),
  };
}

export function pairNotes(pair: PinePair): Note[] {
  return pair.differs === null ? [] : [differs(pair.differs)];
}

export const addNotes = (value: Operand, ...notes: readonly Note[]): Operand => (notes.length === 0 ? value : { ...value, notes: uniqueNotes([...value.notes, ...notes]) });

export function translate(node: Expr, env: Env): Operand {
  const value = shaped(node, env);
  if (env.strict || usesPine(node)) return value;
  return { ...value, text: env.written(node), level: levelOf(node) };
}

function shaped(node: Expr, env: Env): Operand {
  switch (node.kind) {
    case "number":
      return number(node.text);
    case "string":
      return env.strict ? refuse("문자열 값은 옮길 수 없습니다") : operand(node.text, { type: "string" });
    case "color":
      return refuse("색 값은 옮기지 않습니다");
    case "name":
      return named(node.name, env);
    case "unary":
      return unary(node.op, translate(node.operand, env), env);
    case "binary": {
      const [left, right] = [translate(node.left, env), translate(node.right, env)];
      return node.op === "and" || node.op === "or" ? logic(node.op, left, right, env) : arithmetic(node.op, left, right, env);
    }
    case "compare":
      return compare(node, env);
    case "conditional":
      return conditional(translate(node.test, env), translate(node.then, env), translate(node.otherwise, env), env);
    case "call":
      return called(node, env);
    case "subscript":
      return subscript(node, env);
    default:
      return refuse("읽지 못한 문법입니다");
  }
}

function number(text: string): Operand {
  const value = Number(text.replaceAll("_", ""));
  return operand(text, { atDefault: value, constInt: /^\d+$/.test(text) ? value : null, nonzero: value > 0 });
}

function named(name: string, env: Env): Operand {
  if (name === "true" || (!env.strict && name === "True")) return operand("True", { type: "bool" });
  if (name === "false" || (!env.strict && name === "False")) return operand("False", { type: "bool" });
  if (env.strict && name === "na") return env.missing();
  return env.name(name);
}

export function negated(x: Operand): Operand {
  return operand(`not ${x.level === LEVEL.compare ? `(${x.text})` : wrap(x, LEVEL.not)}`, { ...merged(x), level: LEVEL.not, type: "bool" });
}

function unary(op: string, x: Operand, env: Env): Operand {
  const inner = merged(x);
  if (op === "not") {
    const value = negated(x);
    return env.strict && env.version !== 6 && x.blank !== "none" ? addNotes(value, MISSING_COMPARE) : value;
  }
  const minus = op === "-";
  const flip = (held: number | null) => (held === null ? null : minus ? -held : held);
  return operand(`${op}${wrap(x, LEVEL.unary)}`, {
    ...inner,
    level: LEVEL.unary,
    type: x.type,
    constInt: x.constInt === "unknown" ? "unknown" : flip(x.constInt),
    atDefault: flip(x.atDefault),
    nonzero: !minus && x.nonzero,
  });
}

function logic(op: "and" | "or", left: Operand, right: Operand, env: Env): Operand {
  const level = op === "and" ? LEVEL.and : LEVEL.or;
  const value = operand(`${wrap(left, level)} ${op} ${wrap(right, level + 1)}`, { ...merged(left, right), level, type: "bool" });
  return env.strict && env.version !== 5 && left.varies && right.history ? addNotes(value, SKIPPED_SIDE) : value;
}

const COMPUTE: Readonly<Record<string, (a: number, b: number) => number>> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "//": (a, b) => Math.floor(a / b),
  "%": (a, b) => a - b * Math.floor(a / b),
  "**": (a, b) => a ** b,
};

function dividedAs(left: Operand, right: Operand, env: Env): "/" | "//" {
  const [a, b] = [left.constInt, right.constInt];
  if (!env.strict || env.version === 6 || a === null || b === null) return "/";
  if (typeof a === "number" && typeof b === "number" && b !== 0) {
    if (a % b === 0) return "/";
    if (env.version === 5 && a > 0 && b > 0) return "//";
  }
  return refuse("정수끼리 나눈 값은 파인과 달라질 수 있습니다");
}

const steady = (value: Operand) => !value.varies && !value.fromInput && value.atDefault !== null && value.atDefault !== 0;

function arithmetic(op: string, left: Operand, right: Operand, env: Env): Operand {
  const written = op === "/" ? dividedAs(left, right, env) : op;
  const compute = COMPUTE[written];
  const power = written === "**";
  const level = power ? LEVEL.power : written === "+" || written === "-" ? LEVEL.sum : LEVEL.term;
  const [leftMin, rightMin] = power ? [LEVEL.atom, LEVEL.unary] : [level, level + 1];
  const divides = written === "/" || written === "//" || written === "%";
  const holes = (divides && !right.nonzero && !steady(right)) || (power && !left.nonzero);
  const whole = !compute || left.constInt === null || right.constInt === null || power || (env.strict && env.version === 6 && written === "/")
    ? null
    : typeof left.constInt === "number" && typeof right.constInt === "number" ? compute(left.constInt, right.constInt) : "unknown";
  const inner = merged(left, right);
  return operand(`${wrap(left, leftMin)} ${written} ${wrap(right, rightMin)}`, {
    ...inner,
    level,
    blank: holes ? worst(inner.blank, "some") : inner.blank,
    constInt: typeof whole === "number" && !Number.isInteger(whole) ? null : whole,
    atDefault: compute && left.atDefault !== null && right.atDefault !== null ? compute(left.atDefault, right.atDefault) : null,
  });
}

function compare(node: Expr & { kind: "compare" }, env: Env): Operand {
  const first = translate(node.first, env);
  const rest = node.rest.map((part) => ({ op: part.op, value: translate(part.operand, env) }));
  const all = [first, ...rest.map((part) => part.value)];
  if (env.strict && all.some((part) => part.missingLiteral)) refuse("`na`와 견주는 식은 옮길 수 없습니다. `na(x)`로 적어 주세요");
  const text = [wrap(first, LEVEL.bitor), ...rest.flatMap((part) => [part.op, wrap(part.value, LEVEL.bitor)])].join(" ");
  const value = operand(text, { ...merged(...all), level: LEVEL.compare, type: "bool" });
  if (!env.strict || value.blank === "none") return value;
  const unequal = rest.some((part) => part.op === "!=");
  const sameBools = env.version !== 6 && rest.some((part) => part.op === "==") && all.every((part) => part.type === "bool");
  return unequal || sameBools ? addNotes(value, MISSING_COMPARE) : value;
}

function conditional(test: Operand, then: Operand, otherwise: Operand, env: Env): Operand {
  const inner = merged(test, then, otherwise);
  const fixed = !test.varies && !test.fromInput && then.constInt !== null && otherwise.constInt !== null;
  const value = operand(`${wrap(then, LEVEL.or)} if ${wrap(test, LEVEL.or)} else ${wrap(otherwise, LEVEL.conditional)}`, {
    ...inner,
    blank: worst(then.blank, otherwise.blank),
    level: LEVEL.conditional,
    type: then.missingLiteral ? otherwise.type : then.type,
    nonzero: then.nonzero && otherwise.nonzero,
    constInt: fixed ? "unknown" : null,
  });
  return env.strict && test.varies && (then.history || otherwise.history) ? addNotes(value, UNPICKED_BRANCH) : value;
}

function called(node: Expr & { kind: "call" }, env: Env): Operand {
  const name = node.callee.kind === "name" ? node.callee.name : null;
  if (name !== null && env.strict) env.callable(name);
  const pair = name === null ? undefined : PINE_PAIRS.get(name);
  if (name !== null && pair) {
    if (!pair.emit) refuse(`\`${name}\`는 \`[a, b] = ${name}(…)\`처럼 나눠 받아야 합니다`);
    return addNotes(pair.emit(bindCall(pair, name, node.args, env)), ...pairNotes(pair));
  }
  if (env.strict) return env.foreign(node);
  const args = node.args.map((arg) => ({ name: arg.name, value: translate(arg.value, env) }));
  const callee = name ?? env.written(node.callee);
  return operand(`${callee}(${args.map((arg) => (arg.name === null ? arg.value.text : `${arg.name}=${arg.value.text}`)).join(", ")})`, {
    ...merged(...args.map((arg) => arg.value)),
    type: "unknown",
    blank: worst("lead", ...args.map((arg) => arg.value.blank)),
    varies: true,
    history: true,
    stateful: true,
  });
}

function subscript(node: Expr & { kind: "subscript" }, env: Env): Operand {
  if (env.strict) {
    const past = env.past(node.value, node.index);
    if (past) return past;
    env.lag(node.value, node.index);
  }
  const inner = translate(node.value, env);
  const value = node.value.kind === "name" ? inner : { ...inner, stateful: true };
  const lag = translate(node.index, env);
  if (value.type !== "bool" || !env.strict) return lagged(value, lag);
  const past = lagged({ ...value, text: `1 if ${wrap(value, LEVEL.or)} else 0`, level: LEVEL.conditional, type: "number" }, lag);
  return operand(`${past.text} > 0`, { ...merged(past), level: LEVEL.compare, type: "bool" });
}
