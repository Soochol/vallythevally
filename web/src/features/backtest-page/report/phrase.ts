import { compositeOf, same, twinCalls, type Recognized, type Scaled } from "./composites";
import type { Expr, Span, Statement } from "./strategyParse";
import { particle } from "../../../lib/josa";

export type BarUnit = "일" | "주" | "달" | "봉";

export type Slot = { kind: "param"; id: number } | { kind: "literal"; key: string; label: string; range: Span; also?: Span[]; low: number; high: number; step: number; whole: boolean; scale: number; initial: number };

export type SlotKind = "bars" | "multiple" | "rsi" | "percent" | "ratio" | "count" | "rank" | "amount" | "value";

export type Part = { kind: "text"; text: string } | { kind: "number"; text: string; value: number; slot: Slot } | { kind: "choice"; text: string; side: "buy" | "sell"; value: "open" | "close" };

export interface Clause {
  stem: Part[];
  after: Part[] | null;
  short: Part[] | null;
}

const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;
const FINALS = 28;
const NIEUN = 4;
const RIEUL = 8;
const RIEUL_MIEUM = 10;
const MIEUM = 16;

function closedWith(stem: string, open: number, afterRieul: number, otherwise: string): string | null {
  const code = stem.charCodeAt(stem.length - 1);
  if (code < HANGUL_FIRST || code > HANGUL_LAST) return null;
  const final = (code - HANGUL_FIRST) % FINALS;
  const added = final === 0 ? open : final === RIEUL ? afterRieul - RIEUL : null;
  return added === null ? `${stem}${otherwise}` : `${stem.slice(0, -1)}${String.fromCharCode(code + added)}`;
}

export const nominal = (stem: string): string => closedWith(stem, MIEUM, RIEUL_MIEUM, "음") ?? `${stem}임`;

export const adnominal = (stem: string): string => closedWith(stem, NIEUN, NIEUN, "은") ?? `${stem}인`;

const decimalsOf = (value: number) => String(value).split(".")[1]?.length ?? 0;

const rounded = (value: number) => Number(value.toPrecision(12));

type Bounds = Pick<Extract<Slot, { kind: "literal" }>, "label" | "low" | "high" | "step" | "whole">;

function free(value: number): Bounds {
  const step = rounded(10 ** -decimalsOf(value));
  return { label: "기준값", low: Math.min(0, value * 2), high: Math.max(value * 2, step * 10), step, whole: false };
}

const BOUNDS: Record<SlotKind, (value: number) => Bounds> = {
  bars: () => ({ label: "기간", low: 1, high: 250, step: 1, whole: true }),
  multiple: () => ({ label: "배수", low: 0.1, high: 10, step: 0.1, whole: false }),
  rsi: () => ({ label: "기준값", low: 0, high: 100, step: 1, whole: false }),
  percent: () => ({ label: "기준값", low: -50, high: 50, step: 0.5, whole: false }),
  ratio: () => ({ label: "기준값", low: 10, high: 1000, step: 10, whole: false }),
  count: () => ({ label: "횟수", low: 1, high: 20, step: 1, whole: true }),
  rank: () => ({ label: "순위", low: 1, high: 100, step: 1, whole: true }),
  amount: (value) => {
    if (value <= 0) return { ...free(value), label: "금액" };
    const step = rounded(10 ** (Math.floor(Math.log10(value)) - 1));
    return { label: "금액", low: rounded(Math.floor(value / 10 / step) * step), high: rounded(Math.ceil((value * 10) / step) * step), step, whole: false };
  },
  value: free,
};

const UNBOUNDED_AT_ZERO = new Set<SlotKind>(["amount", "value"]);

function boundsOf(kind: SlotKind, initial: number, value: number): Bounds {
  const bounds = BOUNDS[kind](initial);
  return { ...bounds, low: Math.min(bounds.low, initial, value), high: Math.max(bounds.high, initial, value) };
}

export class NoPhrase extends Error {}

const FORMING_UNITS: Partial<Record<string, BarUnit>> = { "1W": "주", "1M": "달" };

export const formingLead = (unit: BarUnit) => `그날까지의 이번 ${unit} 봉으로`;

export function formingOf(expr: Expr): { unit: BarUnit; inner: Expr } | null {
  if (expr.kind !== "call" || expr.name !== "tf" || expr.args.length !== 2 || Object.keys(expr.named).join() !== "current") return null;
  const [period, inner] = expr.args;
  const current = expr.named.current!;
  const unit = period!.kind === "string" ? FORMING_UNITS[period!.value] : undefined;
  return unit && current.kind === "name" && current.name === "True" ? { unit, inner: inner! } : null;
}

export const figure = (value: number) => value.toLocaleString("ko-KR", { maximumSignificantDigits: 15 }).replace("-", "−");

const no = (): never => {
  throw new NoPhrase();
};

export type Scope = ReadonlyMap<string, Expr | null>;

export interface Definition {
  params: string[];
  body: Statement[] | null;
}

export function expand(expr: Expr, scope: Scope, definitions: ReadonlyMap<string, Definition>, globals: Scope = scope, depth = 0): Expr {
  if (depth > 12) return no();
  const go = (child: Expr) => expand(child, scope, definitions, globals, depth + 1);
  switch (expr.kind) {
    case "number":
    case "string":
      return expr;
    case "name": {
      if (!scope.has(expr.name)) return expr;
      return scope.get(expr.name) ?? no();
    }
    case "call": {
      const definition = definitions.get(expr.name);
      if (definition) return inline(expr, definition, scope, definitions, globals, depth + 1);
      if (expr.name === "param") {
        const first = expr.args[0] ?? expr.named.default;
        return first?.kind === "number" ? first : no();
      }
      return { ...expr, args: expr.args.map(go), named: Object.fromEntries(Object.entries(expr.named).map(([key, value]) => [key, go(value)])) };
    }
    case "binary":
    case "compare":
    case "logic":
      return { ...expr, left: go(expr.left), right: go(expr.right) };
    case "not":
      return { ...expr, operand: go(expr.operand) };
    case "opaque":
      return expr.choice ? { ...expr, choice: { then: go(expr.choice.then), test: go(expr.choice.test), otherwise: go(expr.choice.otherwise) } } : expr;
  }
}

function inline(call: Expr & { kind: "call" }, definition: Definition, scope: Scope, definitions: ReadonlyMap<string, Definition>, globals: Scope, depth: number): Expr {
  if (!definition.body || Object.keys(call.named).length > 0 || call.args.length !== definition.params.length) return no();
  const local = new Map(globals);
  definition.params.forEach((name, at) => local.set(name, expand(call.args[at]!, scope, definitions, globals, depth)));
  for (const statement of definition.body) {
    if (statement.kind === "assign") local.set(statement.name, expand(statement.value, local, definitions, globals, depth));
    else if (statement.kind === "return") return expand(statement.value, local, definitions, globals, depth);
  }
  return no();
}

const SERIES: Record<string, string> = {
  close: "종가",
  open: "시가",
  high: "고가",
  low: "저가",
  value: "거래대금",
  volume: "거래량",
  program_net: "프로그램 순매수",
  whale_net: "고래 순매수",
  market_cap: "시가총액",
};

const AMOUNTS = new Set(["value", "volume", "program_net", "whale_net", "market_cap"]);

const FLOWS = new Set(["program_net", "whale_net"]);

export const text = (value: string): Part => ({ kind: "text", text: value });

export const after = (parts: Part[], withFinal: string, withoutFinal: string): Part[] => [...parts, text(particle(parts.map((part) => part.text).join(""), withFinal, withoutFinal))];

const seriesOf = (expr: Expr | undefined): string | null => (expr?.kind === "name" && Object.hasOwn(SERIES, expr.name) ? expr.name : null);

function unitOf(expr: Expr, bar: BarUnit): string {
  const series = seriesOf(expr);
  if (series) return series === "volume" ? "주" : "원";
  if (expr.kind === "binary") return unitOf(expr.left.kind === "number" ? expr.right : expr.left, bar);
  if (expr.kind !== "call") return "";
  if (expr.name === "roc" || expr.name === "pct_change") return "%";
  if (expr.name === "rsi" || expr.name.startsWith("macd")) return "";
  if (expr.name === "atr" || expr.name.startsWith("ichimoku")) return "원";
  return expr.args[0] ? unitOf(expr.args[0], bar) : "";
}

export interface Speaker {
  bar: BarUnit;
  paramAt: (start: number) => number | null;
  literalAt: (expr: Expr) => { key: string; initial: number } | null;
}

const isSum = (expr: Expr) => expr.kind === "binary" && (expr.op === "+" || expr.op === "-");

const DAY_WORD: Record<BarUnit, string> = { 일: "날", 주: "주", 달: "달", 봉: "봉" };

const SINCE_PREVIOUS: Record<BarUnit, string> = { 일: "전일대비", 주: "전주대비", 달: "전월대비", 봉: "직전 봉 대비" };

const REACHED_NAME = {
  highest: { high: "신고가", close: "종가 신고가", open: "시가 신고가", low: "저가 신고가", volume: "신고거래량", value: "신고거래대금" },
  lowest: { low: "신저가", close: "종가 신저가", open: "시가 신저가", high: "고가 신저가", volume: "신저거래량", value: "신저거래대금" },
} as const;

const ICHIMOKU_USUAL = [9, 26, 52, 26];

const ichimokuName = (settings: number[]) => (settings.every((value, at) => value === ICHIMOKU_USUAL[at]) ? "일목" : `일목(${settings.map(figure).join("·")})`);

export function phraser(speaker: Speaker) {
  const { bar, paramAt, literalAt } = speaker;
  const plain = figure;

  const linked = new Map<number, Expr[]>();

  const link = (groups: Expr[][]) => {
    for (const group of groups) for (const member of group) linked.set(member.start, group);
  };

  const initialOf = (expr: Expr & { kind: "number" }) => literalAt(expr)?.initial ?? expr.value;

  const keptAt = (expr: Expr, value: number) => expr.kind === "number" && expr.value === value && initialOf(expr) === value && paramAt(expr.start) === null;

  const number = (expr: Expr, unit: string, kind: SlotKind, scale = 1): Part => {
    if (expr.kind !== "number") return no();
    const value = rounded(expr.value / scale);
    const shown = `${plain(value)}${unit}`;
    const id = paramAt(expr.start);
    if (id !== null) return { kind: "number", text: shown, value, slot: { kind: "param", id } };
    const literal = literalAt(expr);
    if (!literal) return text(shown);
    const initial = rounded(literal.initial / scale);
    if (initial === 0 && UNBOUNDED_AT_ZERO.has(kind)) return text(shown);
    const twins = [...new Map((linked.get(expr.start) ?? []).filter((twin) => twin.start !== expr.start).map((twin) => [twin.start, twin])).values()];
    if (twins.some((twin) => !literalAt(twin))) return text(shown);
    const also = twins.length > 0 ? { also: twins.map(({ start, end }) => ({ start, end })) } : {};
    return { kind: "number", text: shown, value, slot: { kind: "literal", key: literal.key, range: { start: expr.start, end: expr.end }, ...also, scale, initial, ...boundsOf(kind, initial, value) } };
  };

  const quantity = (expr: Expr, unit: string, kind: SlotKind): Part[] => {
    if (expr.kind === "binary" && expr.op === "*" && expr.left.kind === "number" && expr.right.kind === "number") {
      if (unit === "원" && (expr.left.value === 1e8 || expr.right.value === 1e8)) return [number(expr.left.value === 1e8 ? expr.right : expr.left, "억원", "amount")];
      return quantity({ ...expr.left, value: expr.left.value * expr.right.value, start: -1, end: -1 } as Expr, unit, kind);
    }
    if (expr.kind !== "number") return no();
    if (unit !== "원" || paramAt(expr.start) !== null) return [number(expr, unit, kind)];
    const size = Math.abs(initialOf(expr));
    if (size >= 1e8) return [number(expr, "억원", "amount", 1e8)];
    return [size >= 1e4 ? number(expr, "만원", "amount", 1e4) : number(expr, "원", "amount")];
  };

  const periods = (expr: Expr | undefined, fallback: number | null = null, suffix = ""): Part => {
    if (expr) return number(expr, `${bar}${suffix}`, "bars");
    return fallback === null ? no() : text(`${fallback}${bar}${suffix}`);
  };

  const closeOnly = (expr: Expr | undefined) => (seriesOf(expr) === "close" ? true : no());

  const back = (count: Expr | undefined): Part[] => {
    if (count?.kind !== "number") return no();
    if (keptAt(count, 1)) return [text(bar === "일" ? "전날 " : bar === "봉" ? "직전 봉의 " : `지난${bar} `)];
    return [periods(count), text(" 전 ")];
  };

  const whole = (expr: Expr | undefined): Part[] => (!expr || isSum(expr) ? no() : noun(expr));

  const noun = (expr: Expr): Part[] => {
    const series = seriesOf(expr);
    if (series) return [text(SERIES[series]!)];
    if (expr.kind === "binary") {
      if (expr.op === "*" && expr.right.kind === "number" && expr.left.kind !== "number") return [...whole(expr.left), text("의 "), number(expr.right, "배", "multiple")];
      if (expr.op === "*" && expr.left.kind === "number" && expr.right.kind !== "number") return [...whole(expr.right), text("의 "), number(expr.left, "배", "multiple")];
      if (expr.op === "+") return [...noun(expr.left), text("에 "), ...after(whole(expr.right), "을", "를"), text(" 더한 값")];
      if (expr.op === "-") return [...noun(expr.left), text("에서 "), ...after(whole(expr.right), "을", "를"), text(" 뺀 값")];
      return no();
    }
    if (expr.kind !== "call" || Object.keys(expr.named).length > 0) return no();
    const [first, second, third, fourth] = expr.args;
    const source = seriesOf(first);
    switch (expr.name) {
      case "sma":
        if (source === "close") return [periods(second, null, "선")];
        if (source) return [periods(second), text(` 평균 ${SERIES[source]}`)];
        return [...whole(first), text("의 "), periods(second), text(" 평균")];
      case "ema":
        if (source === "close") return [periods(second), text(" 지수이동평균")];
        return [...whole(first), text("의 "), periods(second), text(" 지수평균")];
      case "highest":
        if (source === "high") return [periods(second), text(" 최고가")];
        return source ? [periods(second), text(` 가장 높은 ${SERIES[source]}`)] : no();
      case "lowest":
        if (source === "low") return [periods(second), text(" 최저가")];
        return source ? [periods(second), text(` 가장 낮은 ${SERIES[source]}`)] : no();
      case "sum":
        return source && AMOUNTS.has(source) ? [periods(second), text(` ${SERIES[source]} 합`)] : no();
      case "shift":
        return [...back(second), ...whole(first)];
      case "rsi":
        closeOnly(first);
        return [periods(second, 14), text(" RSI")];
      case "roc":
      case "pct_change":
        closeOnly(first);
        return [periods(second), text(" 상승률")];
      case "atr":
        return [periods(first, 14), text(" 평균 진폭")];
      case "stdev":
        return [...whole(first), text("의 "), periods(second), text(" 표준편차")];
      case "bb_upper":
      case "bb_lower": {
        closeOnly(first);
        const width = third ? number(third, "배", "multiple") : text("2배");
        return [periods(second, 20), text(" 볼린저 "), text(expr.name === "bb_upper" ? "위 선" : "아래 선"), text("(표준편차 "), width, text(")")];
      }
      case "bb_mid":
        closeOnly(first);
        return [periods(second, 20), text(" 볼린저 가운데 선")];
      case "macd":
      case "macd_signal": {
        closeOnly(first);
        const shape = [second, third, ...(expr.name === "macd_signal" ? [fourth] : [])];
        const defaults = [12, 26, 9];
        const lengths = shape.flatMap((length, at) => [...(at > 0 ? [text("·")] : []), length ? number(length, "", "bars") : text(String(defaults[at]))]);
        return [...lengths, text(expr.name === "macd" ? " MACD" : " MACD 신호선")];
      }
      case "stoch_k":
      case "stoch_d": {
        if (!first || !second || !third) return no();
        const settings = [first, second, third].flatMap((arg, at) => [...(at > 0 ? [text("·")] : []), number(arg, "", "bars")]);
        return [...settings, text(expr.name === "stoch_k" ? " 스토캐스틱 %K" : " 스토캐스틱 %D")];
      }
      case "ichimoku_conversion":
        return first && !keptAt(first, 9) ? [periods(first), text(" 일목 전환선")] : [text("일목 전환선")];
      case "ichimoku_base":
        return first && !keptAt(first, 26) ? [periods(first), text(" 일목 기준선")] : [text("일목 기준선")];
      case "max": {
        const span = (side: Expr | undefined, name: string, defaults: number[]) => side?.kind === "call" && side.name === name && side.args.every((value, at) => value.kind === "number" && value.value === defaults[at]);
        return expr.args.length === 2 && span(first, "ichimoku_span_a", [9, 26]) && span(second, "ichimoku_span_b", [52]) ? [text("일목 구름 위쪽")] : no();
      }
      default:
        return no();
    }
  };

  const clause = (stem: Part[], short: Part[] | null = null, after: Part[] | null = null): Clause => ({ stem, short, after });

  const moved = (stem: Part[], end: string, adnominal: string, short: Part[] | null = null): Clause => clause([...stem, text(end)], short, [...stem, text(adnominal)]);

  const FLIPPED: Record<string, string> = { ">": "<", "<": ">", ">=": "<=", "<=": ">=" };

  const extreme = (side: Expr): { pick: "highest" | "lowest"; source: string; count: Expr } | null => {
    if (side.kind !== "call" || side.name !== "shift") return null;
    const [inner, offset] = side.args;
    if (!offset || !keptAt(offset, 1) || inner?.kind !== "call" || (inner.name !== "highest" && inner.name !== "lowest")) return null;
    const source = seriesOf(inner.args[0]);
    const count = inner.args[1];
    return source && count ? { pick: inner.name, source, count } : null;
  };

  const REACHED = { highest: { high: " 신고가", close: " 종가 신고가" }, lowest: { low: " 신저가", close: " 종가 신저가" } } as const;

  const newExtreme = (pick: "highest" | "lowest", source: string, count: Expr): Part[] | null => {
    const word = (REACHED[pick] as Record<string, string>)[source];
    return word ? [periods(count), text(word)] : null;
  };

  const boundKind = (left: Expr, unit: string): SlotKind => {
    if (unit === "%") return "percent";
    if (unit === "원" || unit === "주") return "amount";
    return left.kind === "call" && left.name === "rsi" ? "rsi" : "value";
  };

  const isAmount = (side: Expr) => {
    const source = seriesOf(side);
    return (source !== null && AMOUNTS.has(source)) || (side.kind === "call" && side.name === "sum");
  };

  const isConstant = (side: Expr) => side.kind === "number" || (side.kind === "binary" && side.left.kind === "number" && side.right.kind === "number");

  const boundOf = (left: Expr, right: Expr): Part[] => {
    if (!isConstant(right)) return noun(right);
    const unit = unitOf(left, bar);
    return quantity(right, unit, boundKind(left, unit));
  };

  const against = (left: Expr, right: Expr): Part[] => {
    const paired = left.kind === "call" && left.name === "stoch_k" && right.kind === "call" && right.name === "stoch_d" && twinCalls(left, right).length === left.args.length;
    return paired ? [text("%D")] : noun(right);
  };

  const comparison = (op: string, left: Expr, right: Expr): Clause => {
    if (left.kind === "number" && right.kind !== "number") return comparison(FLIPPED[op]!, right, left);
    link(twinCalls(left, right));
    if (left.kind === "call" && left.name === "bars_since") {
      const inner = atom(left.args[0] ?? no(), false);
      if (!inner.after) {
        if (op !== "<") return no();
        const last = inner.stem.at(-1)!;
        return clause([text("최근 "), periods(right), text(" 안에 "), ...inner.stem.slice(0, -1), text(`${adnominal(last.text)} ${DAY_WORD[bar]} 있`)]);
      }
      const since = inner.after;
      const stem = [...since, text(" 지 "), periods(right)];
      if (op === ">=") return clause([...stem, text(" 이상이")]);
      if (op === "<=") return clause([...stem, text(" 이하이")]);
      if (op === ">") return clause([...stem, text("보다 오래 지났")]);
      return clause([...since, text(" 지 "), ...after([periods(right)], "이", "가"), text(" 안 됐")]);
    }
    if (left.kind === "call" && left.name === "count") {
      const [inner, window] = left.args;
      const vi = inner?.kind === "compare" && inner.op === ">" && inner.left.kind === "name" && inner.left.name === "vi_count" && inner.right.kind === "number" && inner.right.value === 0;
      if (!vi || op !== ">=" || right.kind !== "number" || right.value !== 1) return no();
      return clause([text("최근 "), periods(window), text(" 안에 VI가 발동한 적이 있")]);
    }
    const source = seriesOf(left);
    const reach = extreme(right);
    if (source === "close" && reach && op === ">" && reach.pick === "highest") {
      const head = [text("최근 "), periods(reach.count), text(" 가운데 가장 높은 "), text(reach.source === "high" ? "값" : SERIES[reach.source]!)];
      return moved([...after(head, "을", "를"), text(" ")], "넘", "넘은", newExtreme(reach.pick, reach.source, reach.count));
    }
    if (source === "close" && reach && op === "<" && reach.pick === "lowest") {
      const head = [text("최근 "), periods(reach.count), text(" 가운데 가장 낮은 "), text(reach.source === "low" ? "값" : SERIES[reach.source]!), text(" 아래로 ")];
      return moved(head, "내려가", "내려간", newExtreme(reach.pick, reach.source, reach.count));
    }
    if ((source === "value" || source === "volume") && op === ">") {
      const scaled = right.kind === "binary" && right.op === "*" ? right : null;
      const average = scaled ? scaled.left : right;
      if (average.kind === "call" && average.name === "sma" && seriesOf(average.args[0]) === source) {
        const mean = [periods(average.args[1]), text(" 평균")];
        const bound = scaled ? [...mean, text("의 "), number(scaled.right, "배", "multiple")] : mean;
        const short = [text(`${SERIES[source]!} `), ...bound, text(" 넘음")];
        return moved([...after([text(SERIES[source]!)], "이", "가"), text(" "), ...after(bound, "을", "를"), text(" ")], "넘", "넘은", short);
      }
    }
    const named = noun(left);
    const subject = after(named, "이", "가");
    const constant = isConstant(right);
    const flow = (source !== null && FLOWS.has(source)) || (left.kind === "call" && left.name === "sum" && FLOWS.has(seriesOf(left.args[0]) ?? ""));
    if (flow && keptAt(right, 0) && (op === ">" || op === "<")) {
      const sign = op === ">" ? "플러스" : "마이너스";
      return clause([...subject, text(` ${sign}이`)], [...named, text(` ${sign}`)]);
    }
    if (source === "close" && right.kind === "call" && right.name === "sma" && seriesOf(right.args[0]) === "close" && (op === ">" || op === "<")) {
      const line = noun(right);
      return clause([...subject, text(" "), ...line, text(`보다 ${op === ">" ? "높" : "낮"}`)], [...line, text(op === ">" ? " 위" : " 아래")]);
    }
    const bound = constant ? boundOf(left, right) : against(left, right);
    const amount = isAmount(left);
    const short = (ending: string) => (constant ? [...named, text(" "), ...bound, text(ending)] : null);
    if (constant && amount && op === ">") return clause([...subject, text(" "), ...after(bound, "을", "를"), text(" 넘")], short(" 넘음"));
    if (constant && (op === ">=" || op === "<=")) return clause([...subject, text(" "), ...bound, text(op === ">=" ? " 이상이" : " 이하이")]);
    const stem = [...subject, text(" "), ...bound, text("보다 ")];
    if (op === ">") return clause([...stem, text(amount ? "크" : "높")], short(amount ? "보다 큼" : "보다 높음"));
    if (op === "<") return clause([...stem, text(amount ? "작" : "낮")], short(amount ? "보다 작음" : "보다 낮음"));
    if (op === ">=" || op === "<=") return clause([...subject, text(" "), ...bound, text(op === ">=" ? " 이상이" : " 이하이")]);
    return no();
  };

  const EVENTS = new Set(["bars_since", "count", "cross_up", "cross_down"]);

  const eventful = (expr: Expr): boolean => {
    if (expr.kind === "call") return EVENTS.has(expr.name) || [...expr.args, ...Object.values(expr.named)].some(eventful);
    if (expr.kind === "not") return eventful(expr.operand);
    return expr.kind === "binary" || expr.kind === "compare" || expr.kind === "logic" ? eventful(expr.left) || eventful(expr.right) : false;
  };

  const denied = (op: string, left: Expr, right: Expr): Clause => {
    if (eventful(left) || eventful(right)) return no();
    if (left.kind === "number" && right.kind !== "number") return denied(FLIPPED[op]!, right, left);
    const subject = after(noun(left), "이", "가");
    const constant = isConstant(right);
    const bound = boundOf(left, right);
    const amount = isAmount(left);
    if (op === ">=" || op === "<=") return clause([...subject, text(" "), ...bound, text(op === ">=" ? " 이상이 아니" : " 이하가 아니")]);
    if (op === ">" && constant) return clause([...subject, text(" "), ...after(bound, "을", "를"), text(" 넘지 않")]);
    const stem = [...subject, text(" "), ...bound, text("보다 ")];
    if (op === ">") return clause([...stem, text(amount ? "크지 않" : "높지 않")]);
    if (op === "<") return clause([...stem, text(amount ? "작지 않" : "낮지 않")]);
    return no();
  };

  const subjected = (expr: Expr) => after(noun(expr), "이", "가");

  const stated = (short: Part[]): Clause => clause([...short, text("이")], short);

  const bounded = (subject: Expr, min: Expr | null, max: Expr | null): Clause =>
    stated([...subjected(subject), ...(min ? [text(" "), ...boundOf(subject, min), text(" 이상")] : []), ...(max ? [text(" "), ...boundOf(subject, max), text(" 이하")] : [])]);

  const share = ({ value, scale }: Scaled, kind: SlotKind = "percent"): Part => number(value, "%", kind, scale);

  const won = (millions: Expr): Part => {
    if (millions.kind !== "number") return no();
    if (paramAt(millions.start) !== null) return number(millions, "백만원", "amount");
    const size = Math.abs(initialOf(millions)) * 1e6;
    if (size >= 1e8) return number(millions, "억원", "amount", 100);
    return size >= 1e4 ? number(millions, "만원", "amount", 0.01) : number(millions, "원", "amount", 0.000001);
  };

  const composed = ({ composite, twins }: Recognized): Clause => {
    link(twins);
    switch (composite.kind) {
      case "newExtreme": {
        const word = (REACHED_NAME[composite.pick] as Record<string, string>)[composite.series];
        return word ? stated([periods(composite.count), text(` ${word}`)]) : no();
      }
      case "nearExtreme":
        return stated([text("종가가 "), periods(composite.count), text(composite.pick === "highest" ? " 최고가에서 " : " 최저가에서 "), share(composite.pct), text(" 안")]);
      case "pricePercent":
        return clause([...subjected(composite.left), text(" "), ...noun(composite.right), text("보다 "), share(composite.pct), text(composite.higher ? " 이상 높" : " 이상 낮")]);
      case "change": {
        const { count, min, max } = composite;
        const rose = [periods(count), text(" 상승률이"), ...(min ? [text(" "), share(min), text(" 이상")] : []), ...(max ? [text(" "), share(max), text(" 이하")] : [])];
        return min && max ? stated(rose) : clause([...rose, text("이")]);
      }
      case "between":
        return bounded(composite.subject, composite.min, composite.max);
      case "stochasticRange": {
        const { line, min, max } = composite;
        return min && max ? bounded(line, min, max) : comparison(min ? ">=" : "<=", line, (min ?? max)!);
      }
      case "surge": {
        const series = SERIES[composite.series];
        return series ? stated([...after([text(series)], "이", "가"), text(" 직전 "), periods(composite.count), text(" 평균의 "), number(composite.times.value, "배", "multiple", composite.times.scale), text(" 이상")]) : no();
      }
      case "volumeRatio":
        return stated([text(`거래량이 ${SINCE_PREVIOUS[bar]} `), share(composite.pct, "ratio"), text(" 이상")]);
      case "aligned": {
        const { lengths, method } = composite;
        const listed = lengths.flatMap((length, at) => (at < lengths.length - 1 ? [number(length, "", "bars"), text("·")] : [number(length, bar, "bars")]));
        return stated([...listed, text(`${method === "sma" ? "선" : " 지수이동평균"} ${composite.bullish ? "정배열" : "역배열"}`)]);
      }
      case "cloud":
        return stated([text(`종가가 ${ichimokuName(composite.settings)} 구름 ${composite.above ? "위" : "아래"}`)]);
      case "ichimokuCross": {
        const head = text(`${ichimokuName(composite.settings)} 전환선이 기준선${composite.up ? "을 뚫고 " : " 아래로 "}`);
        return composite.up ? moved([head], "올라가", "올라간") : moved([head], "내려가", "내려간");
      }
      case "macdZero": {
        const head = [...subjected(composite.line), text(composite.up ? " 0선을 뚫고 " : " 0선 아래로 ")];
        return composite.up ? moved(head, "올라가", "올라간") : moved(head, "내려가", "내려간");
      }
      case "history":
        return clause([text(`봉이 ${composite.bars}개 이상 있`)]);
      case "flow": {
        const { series, days, min, max } = composite;
        const recent = [text("최근 "), periods(days)];
        if (series === "vi_count") {
          if (!min || max) return no();
          const counted = [...recent, text(" 안에 VI "), number(min, "회", "count"), text(" 이상 ")];
          return clause([...counted, text("발동하")], [...counted, text("발동")]);
        }
        const limit = (bound: Expr, word: string) => [text(" "), won(bound), text(word)];
        return stated([...recent, text(` ${SERIES[series]} 합`), ...(min ? limit(min, " 이상") : []), ...(max ? limit(max, " 이하") : [])]);
      }
    }
  };

  const atom = (expr: Expr, negated: boolean): Clause => {
    if (expr.kind === "not") return atom(expr.operand, !negated);
    const recognized = negated ? null : compositeOf(expr);
    if (recognized) return composed(recognized);
    if (expr.kind === "compare") {
      if (expr.op === "==" && !negated && !isConstant(expr.left) && !isConstant(expr.right) && !same(expr.left, expr.right)) return clause([...subjected(expr.left), text(" "), ...after(noun(expr.right), "과", "와"), text(" 같")]);
      if (!FLIPPED[expr.op]) return no();
      return (negated ? denied : comparison)(expr.op, expr.left, expr.right);
    }
    if (expr.kind !== "call") return no();
    const [first, second] = expr.args;
    if (!first || !second) return no();
    if (expr.name === "rank_top") {
      const rank = [...noun(first), text(" 순위가 "), ...quantity(second, "위", "rank")];
      return negated ? clause([...rank, text(" 안에 들지 않")]) : clause([...rank, text(" 안에 들")]);
    }
    if (negated) return no();
    link(twinCalls(first, second));
    const subject = after(noun(first), "이", "가");
    const target = (): Part[] => {
      if (!isConstant(second)) return against(first, second);
      if (second.kind === "number" && second.value === 0) return [text("0선")];
      return boundOf(first, second);
    };
    if (expr.name === "cross_up") return moved([...subject, text(" "), ...after(target(), "을", "를"), text(" 뚫고 ")], "올라가", "올라간");
    if (expr.name === "cross_down") return moved([...subject, text(" "), ...target(), text(" 아래로 ")], "내려가", "내려간");
    if (expr.name === "rising" || expr.name === "falling") return clause([...subject, text(" "), periods(second), text(expr.name === "rising" ? " 연속 오르" : " 연속 내리")]);
    return no();
  };

  const split = (expr: Expr, negated: boolean, op: "and" | "or"): { expr: Expr; negated: boolean }[] => {
    if (expr.kind === "not") return split(expr.operand, !negated, op);
    if (!negated && expr.kind === "logic" && compositeOf(expr)) return [{ expr, negated }];
    const effective = expr.kind === "logic" ? (negated ? (expr.op === "and" ? "or" : "and") : expr.op) : null;
    if (expr.kind === "logic" && effective === op) return [...split(expr.left, negated, op), ...split(expr.right, negated, op)];
    return [{ expr, negated }];
  };

  const ended = ({ stem }: Clause): Part[] => {
    const last = stem.at(-1)!;
    return [...stem.slice(0, -1), text(nominal(last.text))];
  };

  const joined = (clauses: Clause[], link: string): Part[] => {
    if (clauses.length === 1) return clauses[0]!.short ?? ended(clauses[0]!);
    return clauses.flatMap((item, at) => (at < clauses.length - 1 ? [...item.stem, text(`${link} `)] : ended(item)));
  };

  const linkedClause = (clauses: Clause[], link: string): Clause =>
    clauses.length === 1 ? clauses[0]! : clause(clauses.flatMap((item, at) => (at < clauses.length - 1 ? [...item.stem, text(`${link} `)] : item.stem)));

  const spoken = ({ expr, negated }: { expr: Expr; negated: boolean }): Clause => {
    const forming = formingOf(expr);
    if (!forming) return atom(expr, negated);
    const inner = phraser({ ...speaker, bar: forming.unit }).statement(forming.inner, negated);
    const lead = text(`${formingLead(forming.unit)} `);
    return clause([lead, ...inner.stem], inner.short && [lead, ...inner.short]);
  };

  const statement = (expr: Expr, negated: boolean): Clause => {
    const all = split(expr, negated, "and");
    const only = all.length === 1 ? all[0]! : null;
    const any = only ? split(only.expr, only.negated, "or") : [];
    return any.length > 1 ? linkedClause(any.map(spoken), "거나") : linkedClause(all.map(spoken), "고");
  };

  const condition = (expr: Expr): Part[] => joined([statement(expr, false)], "고");

  return { condition, statement, noun, number };
}
