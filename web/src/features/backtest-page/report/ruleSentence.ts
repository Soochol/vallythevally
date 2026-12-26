import type { ScriptSummaryLine } from "../../../wasm/script/script";
import { callSpans, type Located, type PeriodCode } from "../codeText";
import { AT_LABEL, canFillAtClose, fillTimesOf, fillWords, minBars } from "./fillTimes";
import { after, expand, figure, NoPhrase, phraser, text, type BarUnit, type Definition, type Part, type Slot } from "./phrase";
import { parseStrategy, type Expr, type Statement } from "./strategyParse";

export type { Part, Slot } from "./phrase";

export interface Sentence {
  line: number;
  head: string | null;
  parts: Part[];
}

export const EXITS = [
  { call: "stop_loss", label: "손절", initial: 8, unit: "%", more: "잃거나", last: "잃으면", low: 0.5, high: 50, step: 0.5 },
  { call: "take_profit", label: "익절", initial: 20, unit: "%", more: "벌거나", last: "벌면", low: 1, high: 200, step: 1 },
  { call: "trailing_stop", label: "트레일링 스톱", initial: 12, unit: "%", more: "내리거나", last: "내리면", low: 0.5, high: 50, step: 0.5 },
  { call: "time_stop", label: "최대 보유", initial: 40, unit: "", more: "지나거나", last: "지나면", low: 1, high: 250, step: 1 },
] as const;

const WHOLE_SLOTS: ReadonlySet<string> = new Set(["time_stop", "max_positions"]);

export type ExitCall = (typeof EXITS)[number]["call"];

export interface RuleSentence {
  sentences: Sentence[];
  asides: Sentence[];
  absent: ExitCall[];
  unplaced: number[];
  approximate: boolean;
}

export const barUnitOf = (period: PeriodCode | null, minute: boolean): BarUnit => (minute ? "봉" : period === "1D" ? "일" : period === "1W" ? "주" : period === "1M" ? "달" : "봉");

type Call = Statement & { kind: "call" };

interface Program {
  calls: Map<number, { statement: Call; scope: Map<string, Expr | null> }>;
  definitions: Map<string, Definition>;
  counts: Map<string, number>;
}

function programOf(statements: Statement[]): Program {
  const scope = new Map<string, Expr | null>();
  const definitions = new Map<string, Definition>();
  const calls: Program["calls"] = new Map();
  const counts = new Map<string, number>();
  const expanded = (value: Expr): Expr | null => {
    try {
      return expand(value, scope, definitions);
    } catch (error) {
      if (!(error instanceof NoPhrase)) throw error;
      return null;
    }
  };
  for (const statement of statements) {
    if (statement.kind === "define") definitions.set(statement.name, definitions.has(statement.name) ? { params: statement.params, body: null } : statement);
    else if (statement.kind === "unreadable") for (const name of statement.assigns) scope.set(name, null);
    else if (statement.kind === "assign") scope.set(statement.name, expanded(statement.value));
    else if (statement.kind === "unpack") {
      const values = statement.values.length === statement.names.length ? statement.values.map(expanded) : [];
      statement.names.forEach((name, at) => scope.set(name, values[at] ?? null));
    } else if (statement.kind === "call") {
      calls.set(statement.line, { statement, scope: new Map(scope) });
      counts.set(statement.call.name, (counts.get(statement.call.name) ?? 0) + 1);
    }
  }
  return { calls, definitions, counts };
}

const headed = (line: ScriptSummaryLine): Sentence => {
  const colon = line.text.indexOf(": ");
  return colon < 0 ? { line: line.line, head: null, parts: [text(line.text)] } : { line: line.line, head: line.text.slice(0, colon), parts: [text(line.text.slice(colon + 2))] };
};

export function merged(parts: Part[]): Part[] {
  return parts.reduce<Part[]>((out, part) => {
    const last = out.at(-1);
    if (part.kind === "text" && last?.kind === "text") out[out.length - 1] = text(last.text + part.text);
    else if (part.kind !== "text" || part.text !== "") out.push(part);
    return out;
  }, []);
}

export function ruleSentence(source: string, summary: ReadonlyArray<ScriptSummaryLine>, located: Located | null, bar: BarUnit, minute: boolean): RuleSentence {
  const lines = summary.filter((line) => !line.text.startsWith("「"));
  const statements = parseStrategy(source);
  const program = statements ? programOf(statements) : null;
  const paramAt = (start: number) => located?.params.find((param) => param.range.start === start)?.id ?? null;
  const say = phraser({ bar, paramAt });
  const buys: Sentence[] = [];
  const sells: Sentence[] = [];
  const holdings: Sentence[] = [];
  const asides: Sentence[] = [];
  const exits: { line: number; at: number; parts: Part[] }[] = [];
  const held: Sentence[] = [];
  const times = fillTimesOf(summary);
  const fillable = canFillAtClose(source, minute);
  const words = fillWords(bar);
  let fillsNextOpen = false;
  let timedBuy = false;

  const literal = (expr: Expr, slot: Omit<Extract<Slot, { kind: "literal" }>, "kind" | "range" | "whole">, unit: string): Part => {
    if (expr.kind !== "number") throw new NoPhrase();
    if (paramAt(expr.start) !== null) return say.number(expr, unit);
    const range = { start: expr.start, end: expr.end };
    return { kind: "number", text: `${figure(expr.value)}${unit}`, value: expr.value, slot: { kind: "literal", ...slot, range, whole: WHOLE_SLOTS.has(slot.key), low: Math.min(slot.low, expr.value), high: Math.max(slot.high, expr.value) } };
  };

  const phrase = (line: ScriptSummaryLine): boolean => {
    const found = program?.calls.get(line.line);
    if (!program || !found) return false;
    const { call } = found.statement;
    const read = (expr: Expr) => expand(expr, found.scope, program.definitions);
    const only = (names: string[], positional: number) => {
      if (call.args.length > positional || Object.keys(call.named).some((name) => !names.includes(name))) throw new NoPhrase();
    };
    if (call.name === "buy" || call.name === "sell") {
      const when = call.named.when ?? call.args[0];
      if (!when) return false;
      if (call.name === "sell") {
        only(["when", "label"], 1);
        sells.push({ line: line.line, head: null, parts: merged([...say.condition(read(when)), text(" 팝니다.")]) });
        return true;
      }
      if (program.counts.get("buy") !== 1) return false;
      only(["when", "rank", "max_positions", "size", "at"], 1);
      const bought: Part[] = fillable ? [text(" "), { kind: "choice", text: words.buy[times.buyAt], side: "buy", value: times.buyAt }, text("에 삽니다.")] : [text(" 삽니다.")];
      const entry = merged([...say.condition(read(when)), ...bought]);
      const most = call.named.max_positions;
      const seats = most
        ? literal(read(most), { key: "max_positions", label: "한 번에 담는 종목", low: 1, high: 50, step: 1 }, "종목")
        : text(`${/최대 (\d+)종목/.exec(line.text)?.[1] ?? "10"}종목`);
      const rank = call.named.rank ? say.noun(read(call.named.rank)) : null;
      const holding: Part[] = [text("한 번에 "), seats, text("까지 담")];
      if (rank) holding.push(text("고, 자리가 모자라면 "), ...after(rank, "이", "가"), text(" 높은 것부터 삽니다."));
      else holding.push(text("습니다."));
      const size = call.named.size;
      if (size) {
        if (size.kind !== "call") return false;
        if (size.name === "size_volatility" && size.args.length === 1) holding.push(text(" 비중은 연 변동성 "), say.number(read(size.args[0]!), "%"), text("에 맞춥니다."));
        else if (size.name !== "size_equal" || size.args.length > 0 || Object.keys(size.named).length > 0) return false;
      }
      timedBuy = fillable;
      buys.push({ line: line.line, head: null, parts: entry });
      holdings.push({ line: line.line, head: null, parts: merged(holding) });
      return true;
    }
    const at = EXITS.findIndex((exit) => exit.call === call.name);
    const exit = EXITS[at];
    if (!exit || program.counts.get(exit.call) !== 1) return false;
    only(["pct", "bars", "at"], 1);
    const amount = call.args[0] ?? call.named.pct ?? call.named.bars;
    if (!amount) return false;
    const hold = exit.call === "time_stop" && fillable ? times.hold : null;
    const low = hold ? minBars(times.buyAt, hold.at) : exit.low;
    const chip = literal(read(amount), { key: exit.call, label: exit.label, low, high: exit.high, step: exit.step }, exit.unit || bar);
    if (hold && chip.kind === "number") {
      const count: Part = { ...chip, text: chip.value === 0 ? words.sameBar : `${chip.text} 뒤` };
      const lead = chip.value === 0 ? "산 " : `${words.boughtBar}부터 `;
      held.push({ line: line.line, head: null, parts: [text(lead), count, text(" "), { kind: "choice", text: AT_LABEL[hold.at], side: "sell", value: hold.at }, text("에 팝니다.")] });
      return true;
    }
    const lead = exit.call === "trailing_stop" ? "가장 높았을 때보다 " : exit.call === "time_stop" ? "산 지 " : "";
    exits.push({ line: line.line, at, parts: [text(lead), chip, text(" ")] });
    return true;
  };

  for (const line of lines) {
    if (line.text.startsWith("매수") && line.text.includes("다음 봉 시가에 산다")) fillsNextOpen = true;
    let phrased = false;
    try {
      phrased = phrase(line);
    } catch (error) {
      if (!(error instanceof NoPhrase)) throw error;
    }
    if (phrased) continue;
    const kept = headed(line);
    if (kept.head === "매수") buys.push(kept);
    else if (kept.head?.startsWith("매도") || ["손절", "익절", "트레일링", "시간 청산"].includes(kept.head ?? "")) sells.push(kept);
    else asides.push(kept);
  }

  exits.sort((a, b) => a.at - b.at);
  const leaving: Sentence[] =
    exits.length === 0
      ? []
      : [{ line: exits[0]!.line, head: null, parts: merged([text(held.length > 0 ? "그 전에 " : ""), ...exits.flatMap((exit, index) => [...exit.parts, text(index < exits.length - 1 ? `${EXITS[exit.at]!.more} ` : `${EXITS[exit.at]!.last} 바로 팝니다.`)])]) }];
  if (times.buyAt === "close" && times.hold?.at === "close") asides.push({ line: 0, head: null, parts: [text("같은 종가에 판 돈으로는 그 종가에 새로 사지 않습니다.")] });
  if (fillsNextOpen && !timedBuy) asides.push({ line: 0, head: null, parts: [text(`매수는 신호가 나온 다음 ${bar === "일" ? "날" : bar} 시가에 합니다.`)] });

  const sentences = [...buys, ...sells, ...held, ...leaving, ...holdings];
  const placed = new Set([...sentences, ...asides].flatMap((sentence) => sentence.parts.flatMap((part) => (part.kind === "number" && part.slot.kind === "param" ? [part.slot.id] : []))));
  const absent = program ? EXITS.filter((exit) => callSpans(source, exit.call).length === 0).map((exit) => exit.call) : [];
  return { sentences, asides, absent, unplaced: (located?.params ?? []).map((param) => param.id).filter((id) => !placed.has(id)), approximate: times.buyAt === "close" };
}
