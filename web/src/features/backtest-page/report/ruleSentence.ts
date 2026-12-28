import type { ScriptSummaryLine } from "../../../wasm/script/script";
import { callArgRange, callSpans, type Located, type PeriodCode, type Range } from "../codeText";
import { alone, alternativesOf, codeOf, conditionsOf, flatten, isOwned, lineAtOffset, linesBehind, ownedSpans, programOf, without, type CallStatement, type Condition, type Frame, type Program } from "./conditions";
import { canFillAtClose, fillTimesOf, fillWords, minBars, type FillAt } from "./fillTimes";
import { expand, figure, NoPhrase, phraser, text, type BarUnit, type Part } from "./phrase";
import { outerOf, parseStrategy, type Expr } from "./strategyParse";


export type { Part, Slot } from "./phrase";

export interface Sentence {
  line: number;
  head: string | null;
  parts: Part[];
}

export const EXITS = [
  { call: "stop_loss", label: "손절", initial: 8, unit: "%", low: 0.5, high: 50, step: 0.5 },
  { call: "take_profit", label: "익절", initial: 20, unit: "%", low: 1, high: 200, step: 1 },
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
  kept: Sentence[];
  asides: Sentence[];
  absent: ExitCall[];
  unplaced: number[];
  approximate: boolean;
}

export const barUnitOf = (period: PeriodCode | null, minute: boolean): BarUnit => (minute ? "봉" : period === "1D" ? "일" : period === "1W" ? "주" : period === "1M" ? "달" : "봉");

export const rowsOf = (items: ConditionItem[]): ConditionRow[] => items.flatMap((item) => (item.kind === "one" ? [item.row] : item.rows));

export const partsOf = (board: RuleBoard): Part[] => [...rowsOf(board.buy.items), ...board.sells].flatMap((row) => row.parts ?? []).concat(board.buy.holding, Object.values(board.exits).map((setting) => setting.part));

export function merged(parts: Part[]): Part[] {
  return parts.reduce<Part[]>((out, part) => {
    const last = out.at(-1);
    if (part.kind === "text" && last?.kind === "text") out[out.length - 1] = text(last.text + part.text);
    else if (part.kind !== "text" || part.text !== "") out.push(part);
    return out;
  }, []);
}

export const plainText = (parts: Part[]) => parts.map((part) => part.text).join("");

const headed = (line: ScriptSummaryLine): Sentence => {
  const colon = line.text.indexOf(": ");
  return colon < 0 ? { line: line.line, head: null, parts: [text(line.text)] } : { line: line.line, head: line.text.slice(0, colon), parts: [text(line.text.slice(colon + 2))] };
};

const EXIT_HEADS = ["손절", "익절", "분할 익절", "트레일링", "시간 청산"];

const phrased = <T>(build: () => T): T | null => {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof NoPhrase)) throw error;
    return null;
  }
};

const calledAs = (expr: Expr, names: string[]): boolean => {
  if (expr.kind === "call") return names.includes(expr.name) || [...expr.args, ...Object.values(expr.named)].some((arg) => calledAs(arg, names));
  if (expr.kind === "not") return calledAs(expr.operand, names);
  return expr.kind === "binary" || expr.kind === "compare" || expr.kind === "logic" ? calledAs(expr.left, names) || calledAs(expr.right, names) : false;
};

const namedAs = (expr: Expr, names: string[]): boolean => {
  if (expr.kind === "name") return names.includes(expr.name);
  if (expr.kind === "call") return [...expr.args, ...Object.values(expr.named)].some((arg) => namedAs(arg, names));
  if (expr.kind === "not") return namedAs(expr.operand, names);
  return expr.kind === "binary" || expr.kind === "compare" || expr.kind === "logic" ? namedAs(expr.left, names) || namedAs(expr.right, names) : false;
};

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

const markOf = (expr: Expr): Mark => MARKS.find(([, holds]) => holds(expr))?.[0] ?? "candle";

const columnOf = (source: string, offset: number) => offset - source.lastIndexOf("\n", offset - 1);

const shapeOf = (code: string) => code.replace(/\d[\d_.]*(e[+-]?\d+)?/g, "#");

function keyed(side: "buy" | "sell", rows: ConditionRow[]): void {
  const seen = new Map<string, number>();
  for (const row of rows) {
    const shape = `${side}:${shapeOf(row.code)}`;
    const nth = seen.get(shape) ?? 0;
    seen.set(shape, nth + 1);
    row.key = `${shape}#${nth}`;
    let slot = 0;
    row.parts = row.parts && row.parts.map((part) => (part.kind === "number" && part.slot.kind === "literal" ? { ...part, slot: { ...part.slot, key: `${row.key}:${slot++}` } } : part));
  }
}

interface Reading {
  source: string;
  program: Program;
  bar: BarUnit;
  paramAt: (start: number) => number | null;
}

const speaker = ({ bar, paramAt }: Reading, source: string, root: Expr, frame: Frame) => {
  const owned = ownedSpans(source, root, frame);
  return { owned, say: phraser({ bar, paramAt, settable: (expr) => isOwned(owned, expr) }) };
};

function rowOf(reading: Reading, callLine: number, when: Expr, frame: Frame, condition: Condition, say: ReturnType<typeof phraser>, removed: string | null): ConditionRow {
  const { source, program } = reading;
  const expanded = phrased(() => expand(condition.negated ? { kind: "not", operand: condition.expr, start: condition.expr.start, end: condition.expr.end } : condition.expr, condition.frame.scope, program.definitions));
  const parts = expanded && phrased(() => merged(say.condition(expanded)));
  return {
    key: "",
    mark: parts && expanded ? markOf(expanded) : "code",
    code: codeOf(source, condition),
    parts,
    lines: linesBehind(source, program, condition),
    at: { line: lineAtOffset(source, condition.expr.start), col: columnOf(source, condition.expr.start) },
    callLine,
    without: removed,
    alone: alone(source, when, frame, condition),
  };
}

function writtenRow(source: string, call: Range, when: Range): ConditionRow {
  const first = lineAtOffset(source, call.start);
  const lines = Array.from({ length: lineAtOffset(source, call.end) - first + 1 }, (_, at) => first + at);
  return { key: "", mark: "code", code: source.slice(when.start, when.end), parts: null, lines, at: { line: lineAtOffset(source, when.start), col: columnOf(source, when.start) }, callLine: first, without: null, alone: source };
}

const whenOf = (statement: CallStatement) => statement.call.named.when ?? statement.call.args[0];

const onlyArgs = (statement: CallStatement, names: string[], positional: number) => statement.call.args.length <= positional && Object.keys(statement.call.named).every((name) => names.includes(name));

function writtenAtTop(source: string, name: "buy" | "sell", line: number): ConditionRow | null {
  const span = callSpans(source, name).find((call) => lineAtOffset(source, call.start) === line);
  if (!span || source.slice(source.lastIndexOf("\n", span.start - 1) + 1, span.start) !== "") return null;
  const when = callArgRange(source, span, { name: "when", position: 0 });
  return when ? writtenRow(source, span, when) : null;
}

export function ruleBoard(source: string, summary: ReadonlyArray<ScriptSummaryLine>, located: Located | null, bar: BarUnit, minute: boolean): RuleBoard {
  const lines = summary.filter((line) => !line.text.startsWith("「"));
  const program = programOf(parseStrategy(source) ?? []);
  const paramAt = (start: number) => located?.params.find((param) => param.range.start === start)?.id ?? null;
  const reading: Reading = { source, program, bar, paramAt };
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
    const low = param?.low ?? Math.min(slot.low, read.value);
    const high = param?.high ?? Math.max(slot.high, read.value);
    const step = param ? (param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100)) : slot.step;
    if (id !== null) return { value: read.value, part: { kind: "number", text: shown, value: read.value, slot: { kind: "param", id } }, low, high, step };
    if (!isOwned(ownedSpans(source, expr, frame), read)) return { value: read.value, part: text(shown), low, high, step };
    return { value: read.value, part: { kind: "number", text: shown, value: read.value, slot: { kind: "literal", ...slot, low, high, range: { start: read.start, end: read.end }, scale: 1 } }, low, high, step };
  };

  const buy = (line: ScriptSummaryLine): boolean => {
    if (!oneBuy) return false;
    const found = program.calls.get(line.line);
    const when = found && found.statement.call.name === "buy" ? whenOf(found.statement) : undefined;
    if (!found || !when) {
      const row = writtenAtTop(source, "buy", line.line);
      if (row) board.buy.items.push({ kind: "one", row });
      return row !== null;
    }
    const { statement, frame } = found;
    const { owned, say } = speaker(reading, source, when, frame);
    const groups = conditionsOf(when, frame);
    const all = flatten(groups);
    const row = (condition: Condition) => rowOf(reading, line.line, when, frame, condition, say, without(source, owned, all, all.indexOf(condition)));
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
      ? (phrased(() => amount(frame, most, "종목", { key: "max_positions", label: "한 번에 담는 종목", low: 1, high: 50, step: 1, whole: true }).part) ?? summarized)
      : summarized;
    const say = phraser({ bar, paramAt, settable: () => false });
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
      const row = writtenAtTop(source, "sell", line.line);
      if (row) board.sells.push(row);
      return row !== null;
    }
    const { say } = speaker(reading, source, when, found.frame);
    board.sells.push(...alternativesOf(when, found.frame).map((condition) => rowOf(reading, line.line, when, found.frame, condition, say, null)));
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
    const setting = phrased(() => amount(frame, written, spec.unit || bar, { key: spec.call, label: spec.label, low, high: spec.high, step: spec.step, whole: spec.call === "time_stop" }));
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
      if (!sell(line)) board.kept.push(headed(line));
    } else if (EXIT_HEADS.includes(head)) {
      if (!exit(line)) board.kept.push(headed(line));
    } else board.asides.push(headed(line));
  }

  keyed("buy", rowsOf(board.buy.items));
  keyed("sell", board.sells);
  if (times.buyAt === "close" && times.hold?.at === "close") board.asides.push({ line: 0, head: null, parts: [text("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.")] });
  if (fillsNextOpen && !board.buy.fill) board.asides.push({ line: 0, head: null, parts: [text(`매수는 신호가 나온 다음 ${bar === "일" ? "날" : bar} 시가에 합니다.`)] });
  board.absent = EXITS.filter((item) => callSpans(source, item.call).length === 0).map((item) => item.call);
  const placed = new Set(partsOf(board).flatMap((part) => (part.kind === "number" && part.slot.kind === "param" ? [part.slot.id] : [])));
  board.unplaced = (located?.params ?? []).map((param) => param.id).filter((id) => !placed.has(id));
  return board;
}
