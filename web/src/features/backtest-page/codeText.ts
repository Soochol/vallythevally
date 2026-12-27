import type { BacktestParamSpec } from "../../api/generated/BacktestParamSpec";
import type { BacktestSource } from "../../api/generated/BacktestSource";
import type { BacktestSpan } from "../../api/generated/BacktestSpan";
import { NAME_CHAR, NAME_PATTERN } from "../../lib/codeName";

export type TokenKind = "keyword" | "builtin" | "strategy" | "number" | "string" | "comment" | "plain";

export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set(["def", "return", "if", "elif", "else", "for", "in", "and", "or", "not", "True", "False"]);
const STRATEGY_FUNCTIONS = new Set(["strategy", "buy", "sell", "stop_loss", "take_profit", "trailing_stop", "time_stop", "costs", "plot", "param", "size_equal", "universe", "add_position", "rebalance", "size_risk", "size_volatility", "mark", "fill", "background", "bar_color", "number", "alert"]);
const BUILTINS = new Set([
  "open", "high", "low", "close", "volume", "value", "hl2", "hlc3", "ohlc4", "sma", "ema", "wma", "rsi", "roc", "momentum", "macd", "macd_signal", "macd_hist", "stoch", "stoch_k", "stoch_d", "stdev",
  "true_range", "atr", "bb", "supertrend", "supertrend_up", "psar", "bb_upper", "bb_mid", "bb_lower", "ichimoku_conversion", "ichimoku_base", "ichimoku_span_a", "ichimoku_span_b", "highest", "lowest", "sum", "cum",
  "change", "pct_change", "shift", "cross_up", "cross_down", "rising", "falling", "count", "bars_since", "defined", "abs", "min", "max", "log", "sqrt", "round", "tf", "symbol", "rank_top", "rank_pct", "range",
  "vwap_n", "cum_day", "since", "donchian_upper", "donchian_mid", "donchian_lower", "obv", "mfi", "cci", "williams_r", "adx", "di_plus", "di_minus",
  "keltner_upper", "keltner_mid", "keltner_lower", "zscore", "gap_up", "gap_down", "poc", "va_high", "va_low", "correlation", "beta", "body", "upper_wick", "lower_wick",
  "kospi", "kosdaq", "program_net", "program_day", "program_qty", "program_qty_day", "program_share", "foreign_net", "institution_net", "foreign_broker_net", "foreign_broker_day",
  "whale_net", "whale_day", "large_day", "mid_day", "retail_day", "trade_speed", "trade_amount", "buy_ratio", "trade_strength", "vi_count",
  "ask_total", "bid_total", "ask_total_won", "bid_total_won", "revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio", "session", "time",
]);

const TOKEN = new RegExp(String.raw`(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|(` + NAME_PATTERN + ")", "g");
const NAMED_ARG = new RegExp(String.raw`^(` + NAME_PATTERN + String.raw`)\s*=(?!=)\s*`);

const BAR_LOOP_HEAD = new RegExp(String.raw`^(\s*for\s+(?:` + NAME_PATTERN + String.raw`)\s+in\s+)bars\s*:`);

function kindOfName(name: string, own: ReadonlySet<string>): TokenKind {
  if (KEYWORDS.has(name)) return "keyword";
  if (own.has(name.normalize("NFC"))) return "plain";
  if (name === "na") return "keyword";
  if (STRATEGY_FUNCTIONS.has(name)) return "strategy";
  if (BUILTINS.has(name)) return "builtin";
  return "plain";
}

export function barsOfLoopAt(line: string): number | undefined {
  return BAR_LOOP_HEAD.exec(line)?.[1]!.length;
}

export function highlightLine(line: string, own: ReadonlySet<string> = new Set()): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const barsAt = barsOfLoopAt(line);
  for (const match of line.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    if (start > at) tokens.push({ kind: "plain", text: line.slice(at, start) });
    const [text, comment, quoted, number, name] = match;
    const kind: TokenKind = comment ? "comment" : quoted ? "string" : number ? "number" : name ? (start === barsAt ? "keyword" : kindOfName(name, own)) : "plain";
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
  return String(Number(value.toPrecision(12)));
}

export function setParamValue(located: Located, id: number, value: number): Located {
  const param = located.params.find((p) => p.id === id);
  if (!param) return located;
  const text = formatNumber(value);
  const next = applyEdit(located, param.range, text, (range) => ({ start: range.start, end: range.start + text.length }));
  return { ...next, params: next.params.map((p) => (p.id === id ? { ...p, value } : p)) };
}

export function shapeOf(located: Located, ids: ReadonlyArray<number>): string | null {
  const blanks = ids.map((id) => located.params.find((param) => param.id === id)?.range);
  if (!blanks.every((range) => range !== undefined)) return null;
  return [...blanks].sort((a, b) => b!.start - a!.start).reduce((text, range) => `${text.slice(0, range!.start)}\u0000${text.slice(range!.end)}`, located.source);
}

export function setLiteral(located: Located, range: Range, value: number): Located {
  const old = located.source.slice(range.start, range.end);
  const text = formatNumber(value);
  return applyEdit(located, range, old.includes(".") && !text.includes(".") ? `${text}.0` : text);
}

export function appendStatement(located: Located, statement: string): Located {
  const end = located.source.trimEnd().length;
  return applyEdit(located, { start: end, end: located.source.length }, `${end === 0 ? "" : "\n"}${statement}\n`);
}

export type PeriodCode = "1D" | "1W" | "1M" | "1Q" | "1Y";

export const PERIODS: ReadonlyArray<{ code: PeriodCode; label: string }> = [
  { code: "1D", label: "일" },
  { code: "1W", label: "주" },
  { code: "1M", label: "월" },
  { code: "1Q", label: "분기" },
  { code: "1Y", label: "년" },
];

export const TOOLBAR_PERIODS = PERIODS.slice(0, 3);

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

function stringEnd(source: string, at: number): number {
  const quote = source[at]!;
  const triple = source.startsWith(quote.repeat(3), at);
  const closing = triple ? quote.repeat(3) : quote;
  for (let i = at + closing.length; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source.startsWith(closing, i)) return i + closing.length;
  }
  return source.length;
}

function scanCall(source: string, from: number, to: number): Call | null {
  const open = source.indexOf("(", from);
  if (open < 0 || open >= to) return null;
  const args: CallArg[] = [];
  const commas: number[] = [];
  let depth = 1;
  let start = -1;
  let end = -1;
  const finish = () => {
    if (start < 0) return;
    const text = source.slice(start, end);
    const named = NAMED_ARG.exec(text);
    args.push({ start, end, name: named ? named[1]!.normalize("NFC") : null, valueStart: start + (named ? named[0].length : 0) });
    start = -1;
  };
  for (let i = open + 1; i < source.length; i++) {
    const ch = source[i]!;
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
    if (start < 0) start = i;
    if (ch === '"' || ch === "'") {
      i = stringEnd(source, i) - 1;
      end = i + 1;
      continue;
    }
    if (CLOSERS.includes(ch)) {
      depth -= 1;
      if (depth === 0) {
        if (start === i) start = -1;
        finish();
        return { open, close: i, args, commas };
      }
    } else if (OPENERS.includes(ch)) depth += 1;
    end = i + 1;
  }
  return null;
}

const QUOTED_OR_REMARK = /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*/g;

const bareCode = (source: string) => source.replace(QUOTED_OR_REMARK, (hidden) => " ".repeat(hidden.length));

export const nameUses = (source: string, name: string) => [...bareCode(source).matchAll(new RegExp(`(?<![${NAME_CHAR}])${name}(?![${NAME_CHAR}])`, "g"))].length;

export function callSpans(source: string, name: string): Range[] {
  return [...bareCode(source).matchAll(new RegExp(String.raw`(?<![.${NAME_CHAR}])(?<!\bdef\s+)${name}\s*\(`, "g"))].flatMap((match) => {
    const call = scanCall(source, match.index, source.length);
    return call ? [{ start: match.index, end: call.close + 1 }] : [];
  });
}

export interface ArgName {
  name: string;
  position: number | null;
}

const argOf = (call: Call, wanted: ArgName): CallArg | undefined =>
  call.args.find((arg) => arg.name === wanted.name) ?? (wanted.position === null ? undefined : call.args.filter((arg) => arg.name === null)[wanted.position]);

export function callArgRange(source: string, span: Range, wanted: ArgName): Range | null {
  const call = scanCall(source, span.start, span.end);
  const arg = call ? argOf(call, wanted) : undefined;
  return arg ? { start: arg.valueStart, end: arg.end } : null;
}

export function setCallArg(source: string, span: Range, wanted: ArgName, value: string | null): string {
  const call = scanCall(source, span.start, span.end);
  if (!call) return source;
  const located: Located = { source, params: [], strategy: null, period: null };
  const arg = argOf(call, wanted);
  if (arg) return value === null ? removeArg(located, call, arg).source : replaceIn(located, { start: arg.valueStart, end: arg.end }, value).source;
  return value === null ? source : appendArg(located, call, `${wanted.name}=${value}`).next.source;
}

function strategyCall(located: Located): Call | null {
  return located.strategy ? scanCall(located.source, located.strategy.start, located.strategy.end) : null;
}

function literalOf(text: string): string | null {
  const trimmed = text.trim();
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'") return null;
  const fence = trimmed.startsWith(quote.repeat(3)) && trimmed.length >= 6 ? quote.repeat(3) : quote;
  return trimmed.length >= fence.length * 2 && trimmed.endsWith(fence) ? trimmed.slice(fence.length, -fence.length) : null;
}

export function startIn(located: Located | null): string | null {
  if (!located) return null;
  const call = strategyCall(located);
  const arg = call?.args.find((a) => a.name === "start");
  return arg ? literalOf(located.source.slice(arg.valueStart, arg.end)) : null;
}

const lineStartOf = (source: string, at: number) => source.lastIndexOf("\n", at - 1) + 1;

const lineEndOf = (source: string, at: number) => {
  const end = source.indexOf("\n", at);
  return end < 0 ? source.length : end;
};

const blank = (text: string) => text.trim() === "";

function replaceIn(located: Located, edit: Range, text: string): Located {
  const delta = text.length - (edit.end - edit.start);
  const next = applyEdit(located, edit, text);
  return { ...next, period: located.period && located.period.end <= edit.start ? located.period : next.period, strategy: located.strategy ? { start: located.strategy.start, end: located.strategy.end + delta } : null };
}

function appendArg(located: Located, call: Call, arg: string): { next: Located; at: number } {
  const { source } = located;
  const last = call.args.at(-1);
  if (!last) return { next: replaceIn(located, { start: call.open + 1, end: call.open + 1 }, arg), at: call.open + 1 };
  const trailing = call.commas.find((c) => c >= last.end);
  if (trailing === undefined) return { next: replaceIn(located, { start: last.end, end: last.end }, `, ${arg}`), at: last.end + 2 };
  if (!source.slice(trailing + 1, call.close).includes("\n")) return { next: replaceIn(located, { start: trailing + 1, end: trailing + 1 }, ` ${arg},`), at: trailing + 2 };
  const indent = /^[ \t]*/.exec(source.slice(lineStartOf(source, last.start)))![0];
  const at = lineEndOf(source, trailing);
  return { next: replaceIn(located, { start: at, end: at }, `\n${indent}${arg},`), at: at + 1 + indent.length };
}

function removeArg(located: Located, call: Call, arg: CallArg): Located {
  const { source } = located;
  const after = call.commas.find((c) => c >= arg.end);
  const ownLine = blank(source.slice(lineStartOf(source, arg.start), arg.start));
  if (after !== undefined) {
    const rest = source.slice(after + 1, lineEndOf(source, after));
    if (ownLine && blank(rest)) return replaceIn(located, { start: lineStartOf(source, arg.start), end: Math.min(source.length, lineEndOf(source, after) + 1) }, "");
    const gap = /^[ \t]*/.exec(source.slice(after + 1))![0].length;
    return replaceIn(located, { start: arg.start, end: after + 1 + gap }, "");
  }
  const before = [...call.commas].reverse().find((c) => c < arg.start);
  if (before === undefined) return replaceIn(located, { start: arg.start, end: arg.end }, "");
  const between = source.slice(before + 1, arg.start);
  if (!between.includes("\n") && !between.includes("#")) return replaceIn(located, { start: before, end: arg.end }, "");
  const tail = source.slice(arg.end, lineEndOf(source, arg.end));
  const argGone = ownLine && blank(tail) ? replaceIn(located, { start: lineStartOf(source, arg.start), end: Math.min(source.length, lineEndOf(source, arg.end) + 1) }, "") : replaceIn(located, { start: arg.start, end: arg.end }, "");
  return replaceIn(argGone, { start: before, end: before + 1 }, "");
}

export function setPeriod(located: Located, code: PeriodCode): Located {
  const literal = `"${code}"`;
  if (located.period) {
    return applyEdit(located, located.period, literal, (range) => ({ start: range.start, end: range.start + literal.length }));
  }
  const call = strategyCall(located);
  if (call) {
    const arg = `period=${literal}`;
    const { next, at } = appendArg(located, call, arg);
    const start = at + "period=".length;
    return { ...next, period: { start, end: start + literal.length } };
  }
  const line = `strategy("내 전략", period=${literal})\n`;
  const next = applyEdit(located, { start: 0, end: 0 }, line);
  const start = line.indexOf(literal);
  return { ...next, strategy: { start: 0, end: line.length - 1 }, period: { start, end: start + literal.length } };
}

export function setStart(located: Located, date: string | null): Located {
  const call = strategyCall(located);
  if (!call) {
    if (date === null) return located;
    const line = `strategy("내 전략", start="${date}")\n`;
    const next = applyEdit(located, { start: 0, end: 0 }, line);
    return { ...next, strategy: { start: 0, end: line.length - 1 } };
  }
  const arg = call.args.find((a) => a.name === "start");
  if (arg) return date === null ? removeArg(located, call, arg) : replaceIn(located, { start: arg.valueStart, end: arg.end }, `"${date}"`);
  return date === null ? located : appendArg(located, call, `start="${date}"`).next;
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
