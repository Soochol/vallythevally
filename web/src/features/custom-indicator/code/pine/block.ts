import { parseExpression, PINE, type Expr, type ExprToken } from "../expression";
import { ALERT_CONDITION } from "./alert";
import { isDraw } from "./draw";
import { PineRefusal, refuse } from "./operand";
import { DRAWN_INSIDE, MADE_INSIDE, NO_BODY, UNREADABLE } from "./reasons";
import { DANGLING, holdsBlock, LEADING, matchedBrackets, type SourceLine } from "./source";
import type { Parsed } from "./statement";

export interface BlockLine {
  readonly row: number;
  readonly above: readonly string[];
  readonly comments: readonly string[];
}

export interface Step {
  readonly line: BlockLine;
  readonly parsed: Parsed;
}

export interface Arm {
  readonly line: BlockLine;
  readonly test: Expr | null;
  readonly body: readonly Step[];
}

export interface Branch {
  readonly kind: "branch";
  readonly arms: readonly Arm[];
}

interface Unit {
  readonly line: BlockLine & { readonly comments: string[] };
  readonly indent: number;
  readonly tokens: ExprToken[];
}

type ParseLine = (statement: { readonly tokens: readonly ExprToken[]; readonly block: boolean }) => Parsed;

const STEP = 4;

const opensArm = ({ tokens }: Unit) => tokens[0]!.text === "if" || tokens[0]!.text === "else";

function unitsOf(rows: readonly SourceLine[]): Unit[] {
  const steps = matchedBrackets(rows);
  const units: Unit[] = [];
  let depth = 0;
  let waiting: SourceLine[] = [];
  const continues = (held: Unit, { indent, tokens }: SourceLine) => {
    if (depth > 0 || DANGLING.has(held.tokens.at(-1)!.text) || LEADING.has(tokens[0]!.text)) return true;
    return indent > held.indent && !(opensArm(held) && (indent - held.indent) % STEP === 0);
  };
  rows.forEach((row, at) => {
    if (row.tokens.length === 0) {
      if (row.comment !== null) waiting.push(row);
      return;
    }
    const held = units.at(-1);
    const own = row.comment === null ? [] : [row.comment];
    if (held && continues(held, row)) {
      held.tokens.push(...row.tokens);
      held.line.comments.push(...waiting.map(({ comment }) => comment!), ...own);
    } else units.push({ line: { row: at, above: waiting.map(({ raw }) => raw), comments: own }, indent: row.indent, tokens: [...row.tokens] });
    waiting = [];
    for (const token of row.tokens) depth += steps.get(token) ?? 0;
  });
  return units;
}

function stepOf({ line, tokens }: Unit, parseLine: ParseLine): Step {
  const parsed = parseLine({ tokens, block: holdsBlock(tokens) });
  if (parsed.kind === "refused") return refuse(parsed.reason, line.row);
  if (parsed.kind === "unpack" || (parsed.kind === "declare" && parsed.op === "=")) return refuse(MADE_INSIDE, line.row);
  if (parsed.kind === "call" && (isDraw(parsed.name) || parsed.name === ALERT_CONDITION)) return refuse(DRAWN_INSIDE, line.row);
  return { line, parsed };
}

function branchFrom(units: readonly Unit[], from: number, parseLine: ParseLine): { readonly branch: Branch; readonly next: number } {
  const { indent } = units[from]!;
  const arms: Arm[] = [];
  let at = from;
  for (;;) {
    const { line, tokens } = units[at]!;
    const tested = at === from ? 1 : tokens[1]?.text === "if" ? 2 : 0;
    const test = tested === 0 ? null : parseExpression(tokens.slice(tested), PINE) ?? refuse(UNREADABLE, line.row);
    if (tested === 0 && tokens.length > 1) refuse(UNREADABLE, line.row);
    const body: Step[] = [];
    at += 1;
    while (at < units.length && units[at]!.indent > indent) {
      const unit = units[at]!;
      if (unit.indent !== indent + STEP) refuse(UNREADABLE, unit.line.row);
      if (unit.tokens[0]!.text === "if") {
        const inner = branchFrom(units, at, parseLine);
        body.push({ line: unit.line, parsed: inner.branch });
        at = inner.next;
      } else {
        body.push(stepOf(unit, parseLine));
        at += 1;
      }
    }
    if (body.length === 0) refuse(NO_BODY, line.row);
    arms.push({ line, test, body });
    if (test === null || units[at]?.indent !== indent || units[at]!.tokens[0]!.text !== "else") return { branch: { kind: "branch", arms }, next: at };
  }
}

export function parseBranch(rows: readonly SourceLine[], parseLine: ParseLine): Parsed {
  try {
    const units = unitsOf(rows);
    const { branch, next } = branchFrom(units, 0, parseLine);
    return next === units.length ? branch : refuse(UNREADABLE, units[next]!.line.row);
  } catch (error) {
    if (error instanceof PineRefusal) return { kind: "refused", reason: error.message, row: error.row, color: null };
    throw error;
  }
}
