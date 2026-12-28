import type { Expr } from "./strategyParse";

export type Extreme = "highest" | "lowest";

export interface Scaled {
  value: Expr;
  scale: number;
}

export type Composite =
  | { kind: "newExtreme"; pick: Extreme; series: string; count: Expr }
  | { kind: "nearExtreme"; pick: Extreme; count: Expr; pct: Scaled }
  | { kind: "pricePercent"; left: Expr; right: Expr; pct: Scaled; higher: boolean }
  | { kind: "change"; count: Expr; min: Scaled | null; max: Scaled | null }
  | { kind: "between"; subject: Expr; min: Expr; max: Expr }
  | { kind: "surge"; series: string; count: Expr; times: Scaled }
  | { kind: "volumeRatio"; pct: Scaled }
  | { kind: "aligned"; method: "sma" | "ema"; lengths: Expr[]; bullish: boolean }
  | { kind: "stochasticRange"; line: Expr; min: Expr | null; max: Expr | null }
  | { kind: "cloud"; above: boolean; settings: number[] }
  | { kind: "ichimokuCross"; up: boolean; settings: number[] }
  | { kind: "macdZero"; up: boolean; line: Expr }
  | { kind: "history"; bars: number }
  | { kind: "flow"; series: string; days: Expr; min: Expr | null; max: Expr | null };

export interface Recognized {
  composite: Composite;
  twins: Expr[][];
}

type Call = Expr & { kind: "call" };
type Compare = Expr & { kind: "compare" };
type Binary = Expr & { kind: "binary" };

const callOf = (expr: Expr | undefined, name: string): Call | null => (expr?.kind === "call" && expr.name === name && Object.keys(expr.named).length === 0 ? expr : null);

const compareOf = (expr: Expr | undefined, ...ops: string[]): Compare | null => (expr?.kind === "compare" && ops.includes(expr.op) ? expr : null);

const binaryOf = (expr: Expr | undefined, op: string): Binary | null => (expr?.kind === "binary" && expr.op === op ? expr : null);

const nameOf = (expr: Expr | undefined): string | null => (expr?.kind === "name" ? expr.name : null);

const numberOf = (expr: Expr | undefined): number | null => (expr?.kind === "number" ? expr.value : null);

export function same(one: Expr, other: Expr): boolean {
  if (one.kind === "number") return other.kind === "number" && one.value === other.value;
  if (one.kind === "string") return other.kind === "string" && one.value === other.value;
  if (one.kind === "name") return other.kind === "name" && one.name === other.name;
  if (one.kind === "call") return other.kind === "call" && one.name === other.name && one.args.length === other.args.length && one.args.every((arg, at) => same(arg, other.args[at]!)) && Object.keys(one.named).length === 0 && Object.keys(other.named).length === 0;
  if (one.kind === "not") return other.kind === "not" && same(one.operand, other.operand);
  if (one.kind === "opaque") return false;
  return other.kind === one.kind && other.op === one.op && same(one.left, other.left) && same(one.right, other.right);
}

const numbersIn = (expr: Expr): Expr[] => {
  if (expr.kind === "number") return [expr];
  if (expr.kind === "call") return expr.args.flatMap(numbersIn);
  return expr.kind === "binary" || expr.kind === "compare" || expr.kind === "logic" ? [...numbersIn(expr.left), ...numbersIn(expr.right)] : [];
};

const alike = (exprs: Expr[]): Expr[][] => {
  const [first, ...rest] = exprs.map(numbersIn);
  return rest.length === 0 ? [] : first!.map((number, at) => [number, ...rest.map((numbers) => numbers[at]!)]);
};

const found = (composite: Composite, twins: Expr[][] = []): Recognized => ({ composite, twins });

const MACD_CALLS = ["macd", "macd_signal"];
const STOCH_CALLS = ["stoch_k", "stoch_d"];

export function twinCalls(left: Expr, right: Expr): Expr[][] {
  if (left.kind !== "call" || right.kind !== "call") return [];
  const family = [MACD_CALLS, STOCH_CALLS].find((names) => names.includes(left.name) && names.includes(right.name));
  if (!family) return [];
  return left.args.flatMap((arg, at) => (right.args[at] && same(arg, right.args[at]) ? [[arg, right.args[at]]] : []));
}

function newExtreme({ left, right }: Compare): Recognized | null {
  const series = nameOf(left);
  const call = callOf(right, "highest") ?? callOf(right, "lowest");
  const [inner, count] = call?.args ?? [];
  return series && call && count && nameOf(inner) === series ? found({ kind: "newExtreme", pick: call.name as Extreme, series, count }) : null;
}

const PERCENT_MARK = /^100+$/;

const TIMES_MARK = /^10+$/;

function percentGap(expr: Expr | undefined) {
  const compared = compareOf(expr, ">=", "<=");
  const scaled = binaryOf(compared?.left, "*");
  const gap = binaryOf(scaled?.left, "-");
  const bound = binaryOf(compared?.right, "*");
  const mark = numberOf(scaled?.right);
  if (!compared || !gap || !bound || mark === null || !PERCENT_MARK.test(String(mark)) || bound.left.kind !== "number") return null;
  return { op: compared.op, gap, base: bound.right, pct: { value: bound.left, scale: mark / 100 } };
}

function nearExtreme(expr: Expr): Recognized | null {
  const measure = percentGap(expr);
  if (measure?.op !== "<=") return null;
  const { gap, base, pct } = measure;
  const pick: Extreme = nameOf(gap.right) === "close" ? "highest" : "lowest";
  const [peak, price] = pick === "highest" ? [gap.left, gap.right] : [gap.right, gap.left];
  const call = callOf(peak, pick);
  const [inner, count] = call?.args ?? [];
  if (nameOf(price) !== "close" || nameOf(inner) !== (pick === "highest" ? "high" : "low") || !count || !same(peak, base)) return null;
  return found({ kind: "nearExtreme", pick, count, pct }, alike([peak, base]));
}

function onePerSide<T>(ops: string[], limits: T[]): { min: T | null; max: T | null } | null {
  if (new Set(ops).size !== ops.length) return null;
  return { min: limits[ops.indexOf(">=")] ?? null, max: limits[ops.indexOf("<=")] ?? null };
}

function closeBefore(expr: Expr): Expr | null {
  const shifted = callOf(expr, "shift");
  const [inner, count] = shifted?.args ?? [];
  return nameOf(inner) === "close" && count ? count : null;
}

function change(parts: Expr[]): Recognized | null {
  const measures = parts.map(percentGap);
  const [first] = measures;
  const count = first && closeBefore(first.gap.right);
  if (!count || !measures.every((measure) => measure && nameOf(measure.gap.left) === "close" && same(measure.gap.right, first.gap.right) && same(measure.base, first.gap.right))) return null;
  const bounds = onePerSide(measures.map((measure) => measure!.op), measures.map((measure) => measure!.pct));
  return bounds && found({ kind: "change", count, ...bounds }, alike(measures.flatMap((measure) => [measure!.gap.right, measure!.base])));
}

function pricePercent(expr: Expr): Recognized | null {
  const measure = percentGap(expr);
  if (measure?.op !== ">=") return null;
  const { gap, base, pct } = measure;
  const priced = (side: Expr) => nameOf(side) !== null || nameOf(callOf(side, "shift")?.args[0]) !== null;
  if (!priced(gap.left) || !priced(gap.right)) return null;
  const higher = same(gap.right, base);
  if (!higher && !same(gap.left, base)) return null;
  const [subject, against] = higher ? [gap.left, gap.right] : [gap.right, gap.left];
  return found({ kind: "pricePercent", left: subject, right: against, pct, higher }, alike([against, base]));
}

const measured = (subject: Expr) => subject.kind === "name" || callOf(subject, "rsi") !== null;

function between(parts: Expr[]): Recognized | null {
  const min = compareOf(parts[0], ">=");
  const max = compareOf(parts[1], "<=");
  if (parts.length !== 2 || !min || !max || min.right.kind !== "number" || max.right.kind !== "number" || !measured(min.left) || !same(min.left, max.left)) return null;
  return found({ kind: "between", subject: min.left, min: min.right, max: max.right }, alike([min.left, max.left]));
}

function previousSum(expr: Expr | undefined): { sum: Call; series: string; count: Expr } | null {
  const shifted = callOf(expr, "shift");
  const sum = callOf(shifted?.args[0], "sum");
  const series = nameOf(sum?.args[0]);
  const count = sum?.args[1];
  return shifted && numberOf(shifted.args[1]) === 1 && sum && series && count ? { sum, series, count } : null;
}

function surge(parts: Expr[]): Recognized | null {
  const positive = compareOf(parts[0], ">");
  const reached = compareOf(parts[1], ">=");
  const before = previousSum(positive?.left);
  const scaled = binaryOf(reached?.left, "*");
  const unscaled = binaryOf(scaled?.left, "*");
  const now = unscaled ?? scaled;
  const mark = unscaled ? numberOf(scaled!.right) : null;
  const bound = binaryOf(reached?.right, "*");
  if (parts.length !== 2 || !positive || !before || !now || !bound || numberOf(positive.right) !== 0) return null;
  if (unscaled && (mark === null || !TIMES_MARK.test(String(mark)))) return null;
  if (nameOf(now.left) !== before.series || !same(now.right, before.count) || bound.left.kind !== "number" || !same(bound.right, positive.left)) return null;
  const windows = [before.count, now.right, previousSum(bound.right)!.count];
  return found({ kind: "surge", series: before.series, count: before.count, times: { value: bound.left, scale: mark ?? 1 } }, [windows]);
}

function volumeRatio(parts: Expr[]): Recognized | null {
  const positive = compareOf(parts[0], ">");
  const reached = compareOf(parts[1], ">=");
  const before = callOf(positive?.left, "shift");
  const now = binaryOf(reached?.left, "*");
  const bound = binaryOf(reached?.right, "*");
  if (parts.length !== 2 || !positive || !before || !now || !bound || numberOf(positive.right) !== 0) return null;
  const mark = numberOf(now.right);
  if (nameOf(before.args[0]) !== "volume" || numberOf(before.args[1]) !== 1 || nameOf(now.left) !== "volume" || mark === null || !PERCENT_MARK.test(String(mark)) || bound.left.kind !== "number" || !same(bound.right, before)) return null;
  return found({ kind: "volumeRatio", pct: { value: bound.left, scale: mark / 100 } });
}

function averageOf(expr: Expr): { method: "sma" | "ema"; length: Expr } | null {
  const call = callOf(expr, "sma") ?? callOf(expr, "ema");
  const [inner, length] = call?.args ?? [];
  return call && length && nameOf(inner) === "close" ? { method: call.name as "sma" | "ema", length } : null;
}

function aligned(parts: Expr[]): Recognized | null {
  const steps = parts.map((part) => compareOf(part, ">", "<"));
  const first = steps[0];
  if (parts.length < 2 || !first || !steps.every((step, at) => step?.op === first.op && (at === 0 || same(steps[at - 1]!.right, step.left)))) return null;
  const lines = [first.left, ...steps.map((step) => step!.right)].map(averageOf);
  if (!lines.every((line) => line !== null && line.method === lines[0]?.method)) return null;
  const lengths = lines.map((line) => line!.length);
  const shared = steps.slice(1).map((step, at) => [lengths[at + 1]!, averageOf(step!.left)!.length]);
  return found({ kind: "aligned", method: lines[0]!.method, lengths, bullish: first.op === ">" }, shared);
}

const definedOf = (expr: Expr | undefined): Expr | null => callOf(expr, "defined")?.args[0] ?? null;

function stochasticRange(parts: Expr[]): Recognized | null {
  const ranges = parts.slice(0, -1).map((part) => compareOf(part, ">=", "<="));
  const slow = callOf(definedOf(parts.at(-1)) ?? undefined, "stoch_d");
  const line = callOf(ranges[0]?.left, "stoch_k");
  if (!slow || !line || slow.args.length !== line.args.length || !slow.args.every((arg, at) => same(arg, line.args[at]!)) || !ranges.every((range) => range && range.right.kind === "number" && same(range.left, line))) return null;
  const bounds = onePerSide(ranges.map((range) => range!.op), ranges.map((range) => range!.right));
  const settings = line.args.map((arg, at) => [arg, ...ranges.slice(1).map((range) => callOf(range!.left, "stoch_k")!.args[at]!), slow.args[at]!]);
  return bounds && found({ kind: "stochasticRange", line, ...bounds }, settings);
}

interface Spans {
  conversion: Expr;
  base: Expr;
  spanB: Expr;
  ahead: Expr;
}

function spansOf(a: Expr | undefined, b: Expr | undefined): Spans | null {
  const first = callOf(a, "shift");
  const second = callOf(b, "shift");
  const [conversion, base] = callOf(first?.args[0], "ichimoku_span_a")?.args ?? [];
  const spanB = callOf(second?.args[0], "ichimoku_span_b")?.args[0];
  const ahead = first?.args[1];
  return conversion && base && spanB && ahead && second?.args[1] && same(ahead, second.args[1]) ? { conversion, base, spanB, ahead } : null;
}

const settingsOf = ({ conversion, base, spanB, ahead }: Spans): number[] | null => {
  const values = [numberOf(conversion), numberOf(base), numberOf(spanB), numberOf(ahead)];
  return values.every((value) => value !== null) ? [values[0]!, values[1]!, values[2]!, values[3]! + 1] : null;
};

function cloud(parts: Expr[]): Recognized | null {
  const [a, b] = [compareOf(parts[0], ">", "<"), compareOf(parts[1], ">", "<")];
  if (parts.length !== 2 || !a || !b || a.op !== b.op || nameOf(a.left) !== "close" || nameOf(b.left) !== "close") return null;
  const spans = spansOf(a.right, b.right);
  const settings = spans && settingsOf(spans);
  return settings ? found({ kind: "cloud", above: a.op === ">", settings }) : null;
}

const crossOf = (expr: Expr | undefined) => callOf(expr, "cross_up") ?? callOf(expr, "cross_down");

const earlier = (expr: Expr | undefined): Expr | null => {
  const shifted = callOf(definedOf(expr) ?? undefined, "shift");
  return shifted && numberOf(shifted.args[1]) === 1 ? shifted.args[0]! : null;
};

function ichimokuCross(parts: Expr[]): Recognized | null {
  const cross = crossOf(parts[0]);
  const [conversion, base] = [callOf(cross?.args[0], "ichimoku_conversion")?.args[0], callOf(cross?.args[1], "ichimoku_base")?.args[0]];
  const spans = spansOf(earlier(parts[1]) ?? undefined, earlier(parts[2]) ?? undefined);
  const settings = spans && settingsOf(spans);
  if (parts.length !== 3 || !cross || !conversion || !base || !spans || !settings || !same(conversion, spans.conversion) || !same(base, spans.base)) return null;
  return found({ kind: "ichimokuCross", up: cross.name === "cross_up", settings });
}

function macdZero(parts: Expr[]): Recognized | null {
  const cross = crossOf(parts[0]);
  const line = callOf(cross?.args[0], "macd");
  const signal = callOf(earlier(parts[1]) ?? undefined, "macd_signal");
  if (parts.length !== 2 || !cross || !line || !signal || numberOf(cross.args[1]) !== 0) return null;
  const settings = twinCalls(line, signal);
  return settings.length === line.args.length ? found({ kind: "macdZero", up: cross.name === "cross_up", line }, settings) : null;
}

const anyOf = (expr: Expr): Expr[] => (expr.kind === "logic" && expr.op === "or" ? [...anyOf(expr.left), ...anyOf(expr.right)] : [expr]);

const FLOW_ROWS = ["program_net", "whale_net", "vi_count"];

function filledSeries(expr: Expr | undefined): string | null {
  const choice = expr?.kind === "opaque" ? expr.choice : undefined;
  const series = nameOf(choice?.then);
  return choice && series && nameOf(definedOf(choice.test) ?? undefined) === series && numberOf(choice.otherwise) === 0 ? series : null;
}

function windowTotal(expr: Expr): { series: string; counts: Expr[] } | null {
  const choice = expr.kind === "opaque" ? expr.choice : undefined;
  const sum = callOf(choice?.then, "sum");
  const guard = callOf(definedOf(choice?.test) ?? undefined, "sum");
  const series = filledSeries(sum?.args[0]);
  const all = filledSeries(callOf(choice?.otherwise, "cum")?.args[0]);
  return sum?.args[1] && guard?.args[1] && series && series === all && filledSeries(guard.args[0]) === series ? { series, counts: [sum.args[1], guard.args[1]] } : null;
}

function millionsOf(expr: Expr | undefined): Expr | null {
  const product = binaryOf(callOf(expr, "round")?.args[0], "*");
  return product && product.left.kind === "number" && numberOf(product.right) === 1_000_000 ? product.left : null;
}

function viCount(expr: Compare): Recognized | null {
  const total = windowTotal(expr.left);
  const days = total?.counts[0];
  if (!total || !days || total.series !== "vi_count" || expr.right.kind !== "number" || !total.counts.every((count) => same(count, days))) return null;
  return found({ kind: "flow", series: total.series, days, min: expr.right, max: null }, [total.counts]);
}

function flow(parts: Expr[]): Recognized | null {
  const [recent, ...bounds] = parts;
  const since = compareOf(recent, "<");
  const days = since?.right;
  const rows = callOf(since?.left, "bars_since")?.args[0];
  if (!days || !rows || anyOf(rows).map((row) => nameOf(definedOf(row) ?? undefined)).join() !== FLOW_ROWS.join()) return null;
  const compared = bounds.map((part) => compareOf(part, ">=", "<="));
  const totals = compared.map((bound) => bound && windowTotal(bound.left));
  const series = totals[0]?.series;
  const limits = compared.map((bound) => millionsOf(bound?.right));
  if (!series || !limits.every((limit) => limit !== null) || !totals.every((total) => total?.series === series && total.counts.every((count) => same(count, days)))) return null;
  const limit = onePerSide(compared.map((bound) => bound!.op), limits);
  return limit && found({ kind: "flow", series, days, ...limit }, [[days, ...totals.flatMap((total) => total!.counts)]]);
}

function history(expr: Expr): Recognized | null {
  const shifted = definedOf(expr);
  const bars = numberOf((shifted && closeBefore(shifted)) ?? undefined);
  return bars === null ? null : found({ kind: "history", bars: bars + 1 });
}

const JOINED = [flow, change, between, surge, volumeRatio, aligned, stochasticRange, cloud, ichimokuCross, macdZero];

const conjuncts = (expr: Expr): Expr[] => (expr.kind === "logic" && expr.op === "and" ? [...conjuncts(expr.left), ...conjuncts(expr.right)] : [expr]);

export function compositeOf(expr: Expr): Recognized | null {
  if (expr.kind === "logic" && expr.op === "and") {
    const parts = conjuncts(expr);
    for (const read of JOINED) {
      const recognized = read(parts);
      if (recognized) return recognized;
    }
    return null;
  }
  if (expr.kind === "call") return history(expr);
  if (expr.kind !== "compare") return null;
  if (expr.op === "==") return newExtreme(expr);
  if (expr.op === ">=") return viCount(expr) ?? change([expr]) ?? pricePercent(expr);
  return expr.op === "<=" ? (change([expr]) ?? nearExtreme(expr)) : null;
}
