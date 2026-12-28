import type { BacktestExitReason } from "../../../api/generated/BacktestExitReason";
import type { ScriptSummaryLine } from "../../../wasm/script/script";
import { callArgRange, callSpans, setLiterals, type Located, type PeriodCode, type Range } from "../codeText";
import { compositeOf } from "./composites";
import { alone, alternativesOf, codeOf, conditionsOf, flatten, formingBodySpans, isOwned, lineAtOffset, linesBehind, ownedSpans, programOf, without, type CallStatement, type Condition, type Frame, type Program } from "./conditions";
import { canFillAtClose, fillTimesOf, fillWords, minBars, type FillAt } from "./fillTimes";
import { expand, figure, formingLead, formingOf, NoPhrase, phraser, text, type BarUnit, type Part, type Slot, type Speaker } from "./phrase";
import { childrenOf, outerOf, parseStrategy, type Expr, type Span } from "./strategyParse";

export type { Part, Slot } from "./phrase";

export interface Sentence {
  line: number;
  head: string | null;
  parts: Part[];
}

export const EXITS = [
  { call: "stop_loss", label: "손절", initial: 8, unit: "%", low: 0.5, high: 50, step: 0.5 },
  { call: "take_profit", label: "익절", initial: 20, unit: "%", low: 1, high: 100, step: 1 },
  { call: "trailing_stop", label: "트레일링 스톱", initial: 12, unit: "%", low: 0.5, high: 50, step: 0.5 },
  { call: "time_stop", label: "최대 보유", initial: 40, unit: "", low: 1, high: 250, step: 1 },
] as const;

export type ExitCall = (typeof EXITS)[number]["call"];

export type Mark = "high" | "volume" | "flow" | "average" | "cross" | "rsi" | "cap" | "rank" | "candle" | "code";

export interface ConditionRow {
  key: string;
  mark: Mark;
  code: string;
  parts: Part[] | null;
  lead: string | null;
  shown: string;
  lines: number[];
  at: { line: number; col: number };
  callLine: number;
  without: string | null;
  alone: string | null;
}

export type ConditionItem = { kind: "one"; row: ConditionRow } | { kind: "any"; rows: ConditionRow[] };

export interface ExitSetting {
  value: number;
  part: Part;
  low: number;
  high: number;
  step: number;
}

export interface KeptExit extends Sentence {
  reason: BacktestExitReason;
}

export interface RuleBoard {
  buy: {
    items: ConditionItem[];
    kept: Sentence[];
    fill: Extract<Part, { kind: "choice" }> | null;
    holding: Part[];
  };
  sells: ConditionRow[];
  exits: Partial<Record<ExitCall, ExitSetting>>;
  holdAt: FillAt | null;
  kept: KeptExit[];
  asides: Sentence[];
  absent: ExitCall[];
  unplaced: number[];
  approximate: boolean;
}

export const setSlot = (located: Located, slot: Extract<Slot, { kind: "literal" }>, value: number): Located => setLiterals(located, [slot.range, ...(slot.also ?? [])], value * slot.scale);

export const barUnitOf = (period: PeriodCode | null, minute: boolean): BarUnit => (minute ? "봉" : period === "1D" ? "일" : period === "1W" ? "주" : period === "1M" ? "달" : "봉");

export const rowsOf = (items: ConditionItem[]): ConditionRow[] => items.flatMap((item) => (item.kind === "one" ? [item.row] : item.rows));

export const partsOf = (board: RuleBoard): Part[] => [...rowsOf(board.buy.items), ...board.sells].flatMap((row) => row.parts ?? []).concat(board.buy.holding, Object.values(board.exits).map((setting) => setting.part));

export const literalsOf = (board: RuleBoard): Map<string, number> =>
  new Map(partsOf(board).flatMap((part) => (part.kind === "number" && part.slot.kind === "literal" ? [[part.slot.key, Number((part.value * part.slot.scale).toPrecision(12))] as const] : [])));

export function merged(parts: Part[]): Part[] {
  return parts.reduce<Part[]>((out, part) => {
    const last = out.at(-1);
    if (part.kind === "text" && last?.kind === "text") out[out.length - 1] = text(last.text + part.text);
    else if (part.kind !== "text" || part.text !== "") out.push(part);
    return out;
  }, []);
}

export const plainText = (parts: Part[]) => parts.map((part) => part.text).join("");

export const rowLabel = (row: ConditionRow) => (row.parts ? plainText(row.parts) : row.lead ? `${row.lead} ${row.shown}` : row.shown);

const headed = (line: ScriptSummaryLine): Sentence => {
  const colon = line.text.indexOf(": ");
  return colon < 0 ? { line: line.line, head: null, parts: [text(line.text)] } : { line: line.line, head: line.text.slice(0, colon), parts: [text(line.text.slice(colon + 2))] };
};

const EXIT_REASONS: Partial<Record<string, BacktestExitReason>> = { 손절: "stop_loss", 익절: "take_profit", "분할 익절": "take_profit", 트레일링: "trailing_stop", "시간 청산": "time_stop" };

const phrased = <T>(build: () => T): T | null => {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof NoPhrase)) throw error;
    return null;
  }
};

const calledAs = (expr: Expr, names: string[]): boolean => (expr.kind === "call" && names.includes(expr.name)) || childrenOf(expr).some((child) => calledAs(child, names));

const namedAs = (expr: Expr, names: string[]): boolean => (expr.kind === "name" && names.includes(expr.name)) || childrenOf(expr).some((child) => namedAs(child, names));

const MARKS: ReadonlyArray<readonly [Mark, (expr: Expr) => boolean]> = [
  ["cross", (expr) => calledAs(expr, ["cross_up", "cross_down"])],
  ["rank", (expr) => calledAs(expr, ["rank_top"])],
  ["flow", (expr) => namedAs(expr, ["program_net", "whale_net"])],
  ["cap", (expr) => namedAs(expr, ["market_cap"])],
  ["high", (expr) => calledAs(expr, ["highest", "lowest"])],
  ["volume", (expr) => namedAs(expr, ["value", "volume"])],
  ["rsi", (expr) => calledAs(expr, ["rsi"])],
  ["average", (expr) => calledAs(expr, ["sma", "ema", "bb_upper", "bb_lower", "bb_mid", "ichimoku_base", "ichimoku_span_a", "ichimoku_span_b"])],
];

const markOf = (expr: Expr): Mark => {
  const forming = formingOf(expr);
  if (forming) return markOf(forming.inner);
  const composite = compositeOf(expr)?.composite;
  if (composite?.kind === "flow") return composite.series === "vi_count" ? "candle" : "flow";
  return MARKS.find(([, holds]) => holds(expr))?.[0] ?? "candle";
};

const columnOf = (source: string, offset: number) => offset - source.lastIndexOf("\n", offset - 1);

function shapeOf(expr: Expr): string {
  if (expr.kind === "number") return "#";
  if (expr.kind === "string") return JSON.stringify(expr.value);
  if (expr.kind === "name") return expr.name;
  const head = expr.kind === "call" ? [expr.name, ...Object.keys(expr.named)].join(" ") : "op" in expr ? expr.op : expr.kind;
  return `${head}(${childrenOf(expr).map(shapeOf).join(",")})`;
}

function numberPaths(expr: Expr, path = "", found = new Map<number, string>()): Map<number, string> {
  if (expr.kind === "number" && !found.has(expr.start)) found.set(expr.start, path);
  childrenOf(expr).forEach((child, at) => numberPaths(child, `${path}.${at}`, found));
  return found;
}

interface Reading {
  source: string;
  program: Program;
  bar: BarUnit;
  paramAt: (start: number) => number | null;
  initials: ReadonlyMap<string, number>;
  keyFor: (side: "buy" | "sell", shape: string) => string;
}

function keyCounter(): Reading["keyFor"] {
  const seen = new Map<string, number>();
  return (side, shape) => {
    const base = `${side}:${shape}`;
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    return `${base}#${nth}`;
  };
}

const literalsIn = ({ initials }: Reading, owned: Span[], key: string, root: Expr): Speaker["literalAt"] => {
  const paths = numberPaths(root);
  return (expr) => {
    if (expr.kind !== "number" || !isOwned(owned, expr)) return null;
    const slot = `${key}:${paths.get(expr.start)}`;
    return { key: slot, initial: initials.get(slot) ?? expr.value };
  };
};

function rowOf(reading: Reading, side: "buy" | "sell", callLine: number, when: Expr, frame: Frame, condition: Condition, owned: Span[], removed: string | null): ConditionRow {
  const { source, program, bar, paramAt } = reading;
  const code = codeOf(source, condition);
  const expanded = phrased(() => expand(condition.negated ? { kind: "not", operand: condition.expr, start: condition.expr.start, end: condition.expr.end } : condition.expr, condition.frame.scope, program.definitions));
  const key = reading.keyFor(side, expanded ? shapeOf(expanded) : code);
  const reachable = isOwned(owned, condition.expr) ? [...owned, ...formingBodySpans(source, program, condition)] : owned;
  const parts = expanded && phrased(() => merged(phraser({ bar, paramAt, literalAt: literalsIn(reading, reachable, key, expanded) }).condition(expanded)));
  const forming = parts ? null : formingOf(condition.expr);
  return {
    key,
    lead: forming && formingLead(forming.unit),
    shown: forming ? codeOf(source, { expr: forming.inner, negated: condition.negated }) : code,
    mark: parts && expanded ? markOf(expanded) : "code",
    code,
    parts,
    lines: linesBehind(source, program, condition),
    at: { line: lineAtOffset(source, condition.expr.start), col: columnOf(source, condition.expr.start) },
    callLine,
    without: removed,
    alone: alone(source, program, when, frame, condition),
  };
}

function writtenRow({ source, keyFor }: Reading, side: "buy" | "sell", call: Range, when: Range): ConditionRow {
  const first = lineAtOffset(source, call.start);
  const lines = Array.from({ length: lineAtOffset(source, call.end) - first + 1 }, (_, at) => first + at);
  const code = source.slice(when.start, when.end);
  return { key: keyFor(side, code), mark: "code", code, parts: null, lead: null, shown: code, lines, at: { line: lineAtOffset(source, when.start), col: columnOf(source, when.start) }, callLine: first, without: null, alone: source };
}

const whenOf = (statement: CallStatement) => statement.call.named.when ?? statement.call.args[0];

const onlyArgs = (statement: CallStatement, names: string[], positional: number) => statement.call.args.length <= positional && Object.keys(statement.call.named).every((name) => names.includes(name));

function writtenAtTop(reading: Reading, name: "buy" | "sell", line: number): ConditionRow | null {
  const { source } = reading;
  const span = callSpans(source, name).find((call) => lineAtOffset(source, call.start) === line);
  if (!span || source.slice(source.lastIndexOf("\n", span.start - 1) + 1, span.start) !== "") return null;
  const when = callArgRange(source, span, { name: "when", position: 0 });
  return when ? writtenRow(reading, name, span, when) : null;
}

export function ruleBoard(source: string, summary: ReadonlyArray<ScriptSummaryLine>, located: Located | null, bar: BarUnit, minute: boolean, initials: ReadonlyMap<string, number> = new Map()): RuleBoard {
  const lines = summary.filter((line) => !line.text.startsWith("「"));
  const program = programOf(parseStrategy(source) ?? []);
  const paramAt = (start: number) => located?.params.find((param) => param.range.start === start)?.id ?? null;
  const reading: Reading = { source, program, bar, paramAt, initials, keyFor: keyCounter() };
  const times = fillTimesOf(summary);
  const fillable = canFillAtClose(source, minute);
  const words = fillWords(bar);
  const board: RuleBoard = { buy: { items: [], kept: [], fill: null, holding: [] }, sells: [], exits: {}, holdAt: null, kept: [], asides: [], absent: [], unplaced: [], approximate: times.buyAt === "close" };
  const oneBuy = callSpans(source, "buy").length === 1;
  let fillsNextOpen = false;

  const amount = (frame: Frame, expr: Expr, unit: string, slot: { key: string; label: string; low: number; high: number; step: number; whole: boolean }): ExitSetting => {
    const read = expand(expr, frame.scope, program.definitions);
    if (read.kind !== "number") throw new NoPhrase();
    const id = paramAt(read.start);
    const shown = `${figure(read.value)}${unit}`;
    const param = id === null ? null : located?.params.find((item) => item.id === id);
    const initial = initials.get(slot.key) ?? read.value;
    const low = param?.low ?? Math.min(slot.low, initial, read.value);
    const high = param?.high ?? Math.max(slot.high, initial, read.value);
    const step = param ? (param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100)) : slot.step;
    if (id !== null) return { value: read.value, part: { kind: "number", text: shown, value: read.value, slot: { kind: "param", id } }, low, high, step };
    if (!isOwned(ownedSpans(source, expr, frame), read)) return { value: read.value, part: text(shown), low, high, step };
    return { value: read.value, part: { kind: "number", text: shown, value: read.value, slot: { kind: "literal", ...slot, low, high, range: { start: read.start, end: read.end }, scale: 1, initial } }, low, high, step };
  };

  const buy = (line: ScriptSummaryLine): boolean => {
    if (!oneBuy) return false;
    const found = program.calls.get(line.line);
    const when = found && found.statement.call.name === "buy" ? whenOf(found.statement) : undefined;
    if (!found || !when) {
      const row = writtenAtTop(reading, "buy", line.line);
      if (row) board.buy.items.push({ kind: "one", row });
      return row !== null;
    }
    const { statement, frame } = found;
    const owned = ownedSpans(source, when, frame);
    const groups = conditionsOf(when, frame, program.definitions);
    const all = flatten(groups);
    const row = (condition: Condition) => rowOf(reading, "buy", line.line, when, frame, condition, owned, without(source, owned, all, all.indexOf(condition)));
    board.buy.items = groups.map((group) => (group.kind === "one" ? { kind: "one", row: row(group.condition) } : { kind: "any", rows: group.conditions.map(row) }));
    if (fillable) board.buy.fill = { kind: "choice", text: words.buy[times.buyAt], side: "buy", value: times.buyAt };
    board.buy.holding = holding(line, statement, frame);
    return true;
  };

  const holding = (line: ScriptSummaryLine, statement: CallStatement, frame: Frame): Part[] => {
    const { max_positions: most, rank, size } = statement.call.named;
    const written = (expr: Expr) => source.slice(outerOf(expr).start, outerOf(expr).end);
    const summarized = text(`${/최대 (\d+)종목/.exec(line.text)?.[1] ?? "10"}종목`);
    const seats = most
      ? (phrased(() => amount(frame, most, "종목", { key: "holding:max_positions", label: "한 번에 담는 종목", low: 1, high: 50, step: 1, whole: true }).part) ?? summarized)
      : summarized;
    const say = phraser({ bar, paramAt, literalAt: () => null });
    const parts: Part[] = [text("한 번에 "), seats];
    if (rank) parts.push(text(", 자리가 모자라면 "), ...(phrased(() => [...say.noun(expand(rank, frame.scope, program.definitions)), text(" 높은 것부터")]) ?? [text(`${written(rank)} 큰 것부터`)]));
    if (size) {
      const target = size.kind === "call" && size.name === "size_volatility" && size.args.length === 1 ? size.args[0]! : null;
      const even = size.kind === "call" && size.name === "size_equal" && size.args.length === 0 && Object.keys(size.named).length === 0;
      const scaled = target && phrased(() => say.number(expand(target, frame.scope, program.definitions), "%", "percent"));
      if (scaled) parts.push(text(", 비중은 연 변동성 "), scaled, text("에 맞춤"));
      else if (!even) parts.push(text(`, 비중은 ${written(size)}`));
    }
    return merged(parts);
  };

  const sell = (line: ScriptSummaryLine): boolean => {
    const found = program.calls.get(line.line);
    const when = found && found.statement.call.name === "sell" && onlyArgs(found.statement, ["when", "label"], 1) ? whenOf(found.statement) : undefined;
    if (!found || !when) {
      const row = writtenAtTop(reading, "sell", line.line);
      if (row) board.sells.push(row);
      return row !== null;
    }
    const owned = ownedSpans(source, when, found.frame);
    board.sells.push(...alternativesOf(when, found.frame, program.definitions).map((condition) => rowOf(reading, "sell", line.line, when, found.frame, condition, owned, null)));
    return true;
  };

  const exit = (line: ScriptSummaryLine): boolean => {
    const found = program.calls.get(line.line);
    const spec = EXITS.find((item) => item.call === found?.statement.call.name);
    if (!found || !spec || callSpans(source, spec.call).length !== 1 || !onlyArgs(found.statement, ["pct", "bars", "at"], 1)) return false;
    const { statement, frame } = found;
    const written = statement.call.args[0] ?? statement.call.named.pct ?? statement.call.named.bars;
    if (!written) return false;
    const hold = spec.call === "time_stop" && fillable ? times.hold : null;
    const low = hold ? minBars(times.buyAt, hold.at) : spec.low;
    const setting = phrased(() => amount(frame, written, spec.unit || bar, { key: `exit:${spec.call}`, label: spec.label, low, high: spec.high, step: spec.step, whole: spec.call === "time_stop" }));
    if (!setting) return false;
    board.exits[spec.call] = setting;
    if (hold) board.holdAt = hold.at;
    return true;
  };

  for (const line of lines) {
    const head = headed(line).head ?? "";
    if (head.startsWith("매수")) {
      if (line.text.includes("다음 봉 시가에 산다")) fillsNextOpen = true;
      if (!buy(line)) board.buy.kept.push(headed(line));
    } else if (head.startsWith("매도")) {
      if (!sell(line)) board.kept.push({ ...headed(line), reason: "signal" });
    } else if (EXIT_REASONS[head]) {
      if (!exit(line)) board.kept.push({ ...headed(line), reason: EXIT_REASONS[head] });
    } else board.asides.push(headed(line));
  }

  if (times.buyAt === "close" && times.hold?.at === "close") board.asides.push({ line: 0, head: null, parts: [text("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.")] });
  if (fillsNextOpen && !board.buy.fill) board.asides.push({ line: 0, head: null, parts: [text(`매수는 신호가 나온 다음 ${bar === "일" ? "날" : bar} 시가에 합니다.`)] });
  board.absent = EXITS.filter((item) => callSpans(source, item.call).length === 0).map((item) => item.call);
  const placed = new Set(partsOf(board).flatMap((part) => (part.kind === "number" && part.slot.kind === "param" ? [part.slot.id] : [])));
  board.unplaced = (located?.params ?? []).map((param) => param.id).filter((id) => !placed.has(id));
  return board;
}
