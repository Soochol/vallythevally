import type { BacktestParamSpec } from "../../api/generated/BacktestParamSpec";
import type { BacktestSource } from "../../api/generated/BacktestSource";
import type { BacktestSpan } from "../../api/generated/BacktestSpan";

export type TokenKind = "keyword" | "builtin" | "strategy" | "number" | "string" | "comment" | "plain";

export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set(["def", "return", "if", "elif", "else", "for", "in", "and", "or", "not", "True", "False"]);
const STRATEGY_FUNCTIONS = new Set(["strategy", "buy", "sell", "stop_loss", "take_profit", "trailing_stop", "time_stop", "costs", "plot", "param", "size_equal", "universe", "add_position", "rebalance", "size_risk", "size_volatility"]);
const BUILTINS = new Set([
  "open", "high", "low", "close", "volume", "value", "sma", "ema", "wma", "rsi", "roc", "momentum", "macd", "macd_signal", "macd_hist", "stoch_k", "stoch_d", "stdev",
  "true_range", "atr", "bb_upper", "bb_mid", "bb_lower", "ichimoku_conversion", "ichimoku_base", "ichimoku_span_a", "ichimoku_span_b", "highest", "lowest", "sum",
  "change", "pct_change", "shift", "cross_up", "cross_down", "rising", "falling", "count", "bars_since", "defined", "abs", "min", "max", "log", "sqrt", "round", "tf", "rank_top", "rank_pct", "range",
]);

const TOKEN = /(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)/g;

function kindOfName(name: string): TokenKind {
  if (KEYWORDS.has(name)) return "keyword";
  if (STRATEGY_FUNCTIONS.has(name)) return "strategy";
  if (BUILTINS.has(name)) return "builtin";
  return "plain";
}

export function highlightLine(line: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (const match of line.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    if (start > at) tokens.push({ kind: "plain", text: line.slice(at, start) });
    const [text, comment, quoted, number, name] = match;
    const kind: TokenKind = comment ? "comment" : quoted ? "string" : number ? "number" : name ? kindOfName(name) : "plain";
    tokens.push({ kind, text });
    at = start + text.length;
  }
  if (at < line.length) tokens.push({ kind: "plain", text: line.slice(at) });
  return tokens;
}

export function offsetAt(source: string, line: number, col: number): number {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const next = source.indexOf("\n", offset);
    if (next < 0) return source.length;
    offset = next + 1;
  }
  let column = 1;
  while (column < col && offset < source.length && source[offset] !== "\n") {
    const code = source.codePointAt(offset) ?? 0;
    offset += code > 0xffff ? 2 : 1;
    column += 1;
  }
  return offset;
}

export interface Range {
  start: number;
  end: number;
}

export interface LocatedParam extends BacktestParamSpec {
  range: Range;
}

export interface Located {
  source: string;
  params: LocatedParam[];
  strategy: Range | null;
  period: Range | null;
}

const rangeOf = (source: string, span: BacktestSpan): Range => ({ start: offsetAt(source, span.line, span.col), end: offsetAt(source, span.endLine, span.endCol) });

export function locate(source: string, located: BacktestSource): Located {
  return {
    source,
    params: located.params.map((param) => ({ ...param, range: rangeOf(source, param.at) })),
    strategy: located.strategy ? rangeOf(source, located.strategy) : null,
    period: located.period ? rangeOf(source, located.period) : null,
  };
}

const shifted = (range: Range, edit: Range, delta: number): Range => {
  if (range.start >= edit.end) return { start: range.start + delta, end: range.end + delta };
  if (range.end >= edit.end) return { start: range.start, end: range.end + delta };
  return range;
};

function applyEdit(located: Located, edit: Range, text: string, edited?: (range: Range) => Range): Located {
  const delta = text.length - (edit.end - edit.start);
  const source = located.source.slice(0, edit.start) + text + located.source.slice(edit.end);
  const move = (range: Range) => (edited && range.start === edit.start && range.end === edit.end ? edited(range) : shifted(range, edit, delta));
  return {
    source,
    params: located.params.map((param) => ({ ...param, range: move(param.range) })),
    strategy: located.strategy ? move(located.strategy) : null,
    period: located.period ? move(located.period) : null,
  };
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(6)));
}

export function setParamValue(located: Located, id: number, value: number): Located {
  const param = located.params.find((p) => p.id === id);
  if (!param) return located;
  const text = formatNumber(value);
  const next = applyEdit(located, param.range, text, (range) => ({ start: range.start, end: range.start + text.length }));
  return { ...next, params: next.params.map((p) => (p.id === id ? { ...p, value } : p)) };
}

export type PeriodCode = "1D" | "1W" | "1M" | "1Q" | "1Y";

export const PERIODS: ReadonlyArray<{ code: PeriodCode; label: string }> = [
  { code: "1D", label: "일" },
  { code: "1W", label: "주" },
  { code: "1M", label: "월" },
  { code: "1Q", label: "분기" },
  { code: "1Y", label: "년" },
];

export function setPeriod(located: Located, code: PeriodCode): Located {
  const literal = `"${code}"`;
  if (located.period) {
    return applyEdit(located, located.period, literal, (range) => ({ start: range.start, end: range.start + literal.length }));
  }
  if (located.strategy) {
    const close = located.strategy.end - 1;
    const inserted = `, period=${literal}`;
    const next = applyEdit(located, { start: close, end: close }, inserted);
    const start = close + ", period=".length;
    return { ...next, period: { start, end: start + literal.length }, strategy: { start: located.strategy.start, end: located.strategy.end + inserted.length } };
  }
  const line = `strategy("내 전략", period=${literal})\n`;
  const next = applyEdit(located, { start: 0, end: 0 }, line);
  const start = line.indexOf(literal);
  return { ...next, strategy: { start: 0, end: line.length - 1 }, period: { start, end: start + literal.length } };
}

export function periodIn(located: Located | null): PeriodCode | null {
  if (!located?.period) return located?.strategy ? "1D" : null;
  const text = located.source.slice(located.period.start + 1, located.period.end - 1);
  return PERIODS.some((p) => p.code === text) ? (text as PeriodCode) : null;
}

interface CallArg {
  start: number;
  end: number;
  name: string | null;
  valueStart: number;
}

interface Call {
  open: number;
  close: number;
  args: CallArg[];
  commas: number[];
}

const OPENERS = "([{";
const CLOSERS = ")]}";

function scanCall(source: string, from: number, to: number): Call | null {
  const open = source.indexOf("(", from);
  if (open < 0 || open >= to) return null;
  const args: CallArg[] = [];
  const commas: number[] = [];
  let depth = 1;
  let quote: string | null = null;
  let start = -1;
  let end = -1;
  const finish = () => {
    if (start < 0) return;
    const text = source.slice(start, end);
    const named = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*/.exec(text);
    args.push({ start, end, name: named ? named[1]! : null, valueStart: start + (named ? named[0].length : 0) });
    start = -1;
  };
  for (let i = open + 1; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      end = i + 1;
      continue;
    }
    if (ch === "#") {
      const stop = source.indexOf("\n", i);
      i = stop < 0 ? source.length : stop - 1;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (depth === 1 && ch === ",") {
      finish();
      commas.push(i);
      continue;
    }
    if (CLOSERS.includes(ch)) {
      depth -= 1;
      if (depth === 0) {
        finish();
        return { open, close: i, args, commas };
      }
    } else if (OPENERS.includes(ch)) depth += 1;
    else if (ch === '"' || ch === "'") quote = ch;
    if (start < 0) start = i;
    end = i + 1;
  }
  return null;
}

function strategyCall(located: Located): Call | null {
  return located.strategy ? scanCall(located.source, located.strategy.start, located.strategy.end) : null;
}

const literalOf = (text: string) => (/^(["'])(.*)\1$/s.exec(text.trim())?.[2] ?? null);

export function startIn(located: Located | null): string | null {
  if (!located) return null;
  const call = strategyCall(located);
  const arg = call?.args.find((a) => a.name === "start");
  return arg ? literalOf(located.source.slice(arg.valueStart, arg.end)) : null;
}

const lineStartOf = (source: string, at: number) => source.lastIndexOf("\n", at - 1) + 1;

export function setStart(located: Located, date: string | null): Located {
  const call = strategyCall(located);
  const shift = (next: Located, edit: Range, text: string): Located => {
    const delta = text.length - (edit.end - edit.start);
    return { ...next, period: located.period && located.period.end <= edit.start ? located.period : next.period, strategy: located.strategy ? { start: located.strategy.start, end: located.strategy.end + delta } : null };
  };
  const apply = (edit: Range, text: string) => shift(applyEdit(located, edit, text), edit, text);
  if (!call) {
    if (date === null) return located;
    const line = `strategy("내 전략", start="${date}")\n`;
    const next = applyEdit(located, { start: 0, end: 0 }, line);
    return { ...next, strategy: { start: 0, end: line.length - 1 } };
  }
  const index = call.args.findIndex((a) => a.name === "start");
  const literal = `"${date}"`;
  if (index >= 0) {
    const arg = call.args[index]!;
    if (date !== null) return apply({ start: arg.valueStart, end: arg.end }, literal);
    const after = call.commas.find((c) => c >= arg.end);
    if (after !== undefined) {
      const ownLine = located.source.slice(lineStartOf(located.source, arg.start), arg.start).trim() === "";
      const rest = located.source.slice(after + 1, located.source.indexOf("\n", after + 1) < 0 ? located.source.length : located.source.indexOf("\n", after + 1));
      if (ownLine && rest.trim() === "") return apply({ start: lineStartOf(located.source, arg.start), end: after + 1 + rest.length + 1 }, "");
      const gap = /^[ \t]*/.exec(located.source.slice(after + 1))![0].length;
      return apply({ start: arg.start, end: after + 1 + gap }, "");
    }
    const before = [...call.commas].reverse().find((c) => c < arg.start);
    return before === undefined ? apply({ start: arg.start, end: arg.end }, "") : apply({ start: before, end: arg.end }, "");
  }
  if (date === null) return located;
  const last = call.args.at(-1);
  if (!last) return apply({ start: call.open + 1, end: call.open + 1 }, `start=${literal}`);
  const trailing = call.commas.find((c) => c >= last.end);
  if (trailing === undefined) return apply({ start: last.end, end: last.end }, `, start=${literal}`);
  const multiline = located.source.slice(trailing + 1, call.close).includes("\n");
  const indent = /^[ \t]*/.exec(located.source.slice(lineStartOf(located.source, last.start)))![0];
  return apply({ start: trailing + 1, end: trailing + 1 }, multiline ? `\n${indent}start=${literal},` : ` start=${literal},`);
}

export const SPANS: ReadonlyArray<{ years: number | null; label: string }> = [
  { years: null, label: "전체" },
  { years: 10, label: "10년" },
  { years: 5, label: "5년" },
  { years: 3, label: "3년" },
  { years: 1, label: "1년" },
];

export function startFor(years: number | null, today: string): string | null {
  if (years === null) return null;
  const monthDay = today.slice(4, 10) === "-02-29" ? "-02-28" : today.slice(4, 10);
  return `${Number(today.slice(0, 4)) - years}${monthDay}`;
}
