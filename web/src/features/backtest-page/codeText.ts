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

const START_ARG = /(,\s*)?\bstart\s*=\s*"([^"]*)"(\s*,\s*)?/;

function withoutComments(text: string): string {
  let quote: string | null = null;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === "#") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop - 1;
    } else out += ch;
  }
  return out;
}

function startArg(located: Located): { match: RegExpExecArray; at: number } | null {
  if (!located.strategy) return null;
  const inside = withoutComments(located.source.slice(located.strategy.start, located.strategy.end));
  const match = START_ARG.exec(inside);
  return match ? { match, at: located.strategy.start + match.index } : null;
}

export function startIn(located: Located | null): string | null {
  return located ? (startArg(located)?.match[2] ?? null) : null;
}

export function setStart(located: Located, date: string | null): Located {
  const found = startArg(located);
  const resize = (next: Located, delta: number): Located => (located.strategy ? { ...next, strategy: { start: located.strategy.start, end: located.strategy.end + delta } } : next);
  if (found) {
    const [whole, before = "", , after = ""] = found.match;
    const text = date === null ? (before && after ? ", " : "") : `${before}start="${date}"${after}`;
    const next = applyEdit(located, { start: found.at, end: found.at + whole.length }, text);
    return resize(next, text.length - whole.length);
  }
  if (date === null) return located;
  if (!located.strategy) {
    const line = `strategy("내 전략", start="${date}")\n`;
    const next = applyEdit(located, { start: 0, end: 0 }, line);
    return { ...next, strategy: { start: 0, end: line.length - 1 } };
  }
  const close = located.strategy.end - 1;
  const head = withoutComments(located.source.slice(located.strategy.start, close)).trimEnd();
  if (head.endsWith(",")) {
    const comma = located.strategy.start + head.length - 1;
    const lineStart = located.source.lastIndexOf("\n", comma) + 1;
    const indent = /^[ \t]*/.exec(located.source.slice(lineStart))![0];
    const trailing = located.source.slice(comma + 1, close).includes("\n") ? `\n${indent}start="${date}",` : ` start="${date}",`;
    return { ...resize(applyEdit(located, { start: comma + 1, end: comma + 1 }, trailing), trailing.length), period: located.period };
  }
  const inserted = `, start="${date}"`;
  const at = located.strategy.start + head.length;
  return { ...resize(applyEdit(located, { start: at, end: at }, inserted), inserted.length), period: located.period };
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
