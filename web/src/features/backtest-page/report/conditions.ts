import { tokenize } from "../../custom-indicator/code/lexer";
import { callSpans, nameUses, type Range } from "../codeText";
import { compositeOf } from "./composites";
import { expand, formingOf, NoPhrase, type Definition, type Scope } from "./phrase";
import { outerOf, parseStrategy, type Expr, type Span, type Statement } from "./strategyParse";

export interface Binding {
  value: Expr | null;
  from: number;
  to: number;
  frame: Frame;
}

export interface Frame {
  env: ReadonlyMap<string, Binding>;
  scope: Scope;
}

export type CallStatement = Statement & { kind: "call" };

export interface Program {
  calls: ReadonlyMap<number, { statement: CallStatement; frame: Frame }>;
  definitions: ReadonlyMap<string, Definition>;
  defined: ReadonlyMap<string, { from: number; to: number }>;
}

type Logic = Expr & { kind: "logic" };

export interface Condition {
  expr: Expr;
  negated: boolean;
  frame: Frame;
  usedAt: number[];
  parent: { logic: Logic; side: "left" | "right" } | null;
}

export type ConditionGroup = { kind: "one"; condition: Condition } | { kind: "any"; conditions: Condition[] };

export function programOf(statements: Statement[]): Program {
  const env = new Map<string, Binding>();
  const scope = new Map<string, Expr | null>();
  const definitions = new Map<string, Definition>();
  const calls = new Map<number, { statement: CallStatement; frame: Frame }>();
  const defined = new Map<string, { from: number; to: number }>();
  const frameNow = (): Frame => ({ env: new Map(env), scope: new Map(scope) });
  const expanded = (value: Expr): Expr | null => {
    try {
      return expand(value, scope, definitions);
    } catch (error) {
      if (!(error instanceof NoPhrase)) throw error;
      return null;
    }
  };
  for (const statement of statements) {
    const frame = frameNow();
    const bind = (name: string, value: Expr | null, phrased: Expr | null) => {
      env.set(name, { value, from: statement.line, to: statement.endLine, frame });
      scope.set(name, phrased);
    };
    if (statement.kind === "define") {
      definitions.set(statement.name, definitions.has(statement.name) ? { params: statement.params, body: null } : statement);
      defined.set(statement.name, { from: statement.line, to: statement.endLine });
    } else if (statement.kind === "unreadable") for (const name of statement.assigns) bind(name, null, null);
    else if (statement.kind === "assign") bind(statement.name, statement.value, expanded(statement.value));
    else if (statement.kind === "unpack") {
      const values = statement.values.length === statement.names.length ? statement.values : [];
      const phrased = values.map(expanded);
      statement.names.forEach((name, at) => bind(name, values[at] ?? null, phrased[at] ?? null));
    } else if (statement.kind === "call") calls.set(statement.line, { statement, frame });
  }
  return { calls, definitions, defined };
}

const FOLLOWED = new Set<Expr["kind"]>(["logic", "compare", "not", "call", "name", "opaque"]);

const followable = (value: Expr) => FOLLOWED.has(value.kind) && !(value.kind === "call" && value.name === "param");

const effective = (logic: Logic, negated: boolean) => (negated ? (logic.op === "and" ? "or" : "and") : logic.op);

function isOneCondition(value: Expr, { scope }: Frame, definitions: Program["definitions"]): boolean {
  if (value.kind !== "logic") return false;
  try {
    return compositeOf(expand(value, scope, definitions)) !== null;
  } catch (error) {
    if (!(error instanceof NoPhrase)) throw error;
    return false;
  }
}

function split(node: Condition, op: "and" | "or", definitions: Program["definitions"]): Condition[] {
  const { expr } = node;
  if (expr.kind === "not") return split({ ...node, expr: expr.operand, negated: !node.negated }, op, definitions);
  if (expr.kind === "name") {
    const binding = node.frame.env.get(expr.name);
    if (binding?.value && followable(binding.value)) {
      const followed = { ...node, expr: binding.value, frame: binding.frame, usedAt: [...node.usedAt, expr.start] };
      return !node.negated && isOneCondition(binding.value, binding.frame, definitions) ? [followed] : split(followed, op, definitions);
    }
  }
  if (expr.kind === "logic" && effective(expr, node.negated) === op)
    return (["left", "right"] as const).flatMap((side) => split({ ...node, expr: expr[side], parent: { logic: expr, side } }, op, definitions));
  return [node];
}

const rootOf = (expr: Expr, frame: Frame): Condition => ({ expr, frame, negated: false, usedAt: [], parent: null });

export const alternativesOf = (when: Expr, frame: Frame, definitions: Program["definitions"]): Condition[] => split(rootOf(when, frame), "or", definitions);

export function conditionsOf(when: Expr, frame: Frame, definitions: Program["definitions"]): ConditionGroup[] {
  return split(rootOf(when, frame), "and", definitions).map((condition) => {
    const alternatives = split(condition, "or", definitions);
    return alternatives.length > 1 ? { kind: "any", conditions: alternatives } : { kind: "one", condition: alternatives[0]! };
  });
}

export const flatten = (groups: ConditionGroup[]): Condition[] => groups.flatMap((group) => (group.kind === "one" ? [group.condition] : group.conditions));

const namesIn = (text: string): string[] => tokenize(text).flatMap((token) => (token.kind === "name" ? [token.text] : []));

export function ownedSpans(source: string, root: Expr, frame: Frame): Span[] {
  const spans: Span[] = [outerOf(root)];
  const visit = (span: Span, env: Frame["env"]) => {
    for (const name of namesIn(source.slice(span.start, span.end))) {
      const binding = env.get(name);
      if (!binding?.value || nameUses(source, name) !== 2) continue;
      const owned = outerOf(binding.value);
      spans.push(owned);
      visit(owned, binding.frame.env);
    }
  };
  visit(spans[0]!, frame.env);
  return spans;
}

export function formingBodySpans(source: string, program: Program, { expr }: Pick<Condition, "expr">): Span[] {
  const inner = formingOf(expr)?.inner;
  if (inner?.kind !== "call" || nameUses(source, inner.name) !== 2) return [];
  return (program.definitions.get(inner.name)?.body ?? []).flatMap((statement) => (statement.kind === "assign" || statement.kind === "return" ? [outerOf(statement.value)] : []));
}

export const isOwned = (spans: Span[], expr: Expr) => expr.end > expr.start && spans.some((span) => span.start <= expr.start && expr.end <= span.end);

const QUOTED_OR_REMARK = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#[^\n]*/g;

const oneLine = (text: string) => text.replace(QUOTED_OR_REMARK, (_, quoted: string | undefined) => quoted ?? "").replace(/[ \t\r]*\n\s*/g, " ").trim();

const BINDS_TIGHTER_THAN_NOT = new Set<Expr["kind"]>(["name", "call", "compare", "number"]);

export function codeOf(source: string, { expr, negated }: Pick<Condition, "expr" | "negated">): string {
  const written = oneLine(source.slice(expr.start, expr.end));
  if (!negated) return written;
  return BINDS_TIGHTER_THAN_NOT.has(expr.kind) ? `not ${written}` : `not (${written})`;
}

export const lineAtOffset = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function outerReads(source: string, program: Program, name: string): string[] {
  const { params, body } = program.definitions.get(name)!;
  const bound = new Set(params);
  if (!body) {
    const { from, to } = program.defined.get(name)!;
    return namesIn(source.split("\n").slice(from - 1, to).join("\n")).filter((read) => !bound.has(read));
  }
  return body.flatMap((statement) => {
    if (statement.kind !== "assign" && statement.kind !== "return") return [];
    const { start, end } = outerOf(statement.value);
    const reads = namesIn(source.slice(start, end)).filter((read) => !bound.has(read));
    if (statement.kind === "assign") bound.add(statement.name);
    return reads;
  });
}

function namesReadBy(source: string, program: Program, code: string): Set<string> {
  const names = new Set<string>();
  const add = (name: string) => {
    if (names.has(name)) return;
    names.add(name);
    if (program.definitions.has(name)) outerReads(source, program, name).forEach(add);
  };
  namesIn(code).forEach(add);
  return names;
}

export function linesBehind(source: string, program: Program, condition: Condition): number[] {
  const lines = source.split("\n");
  const found = new Set<number>([condition.expr.start, condition.expr.end, ...condition.usedAt].map((offset) => lineAtOffset(source, offset)));
  const addSpan = ({ from, to }: { from: number; to: number }) => {
    for (let line = from; line <= to; line += 1) found.add(line);
  };
  const seen = new Set<Binding>();
  const visit = (code: string, env: Frame["env"]) => {
    for (const name of namesReadBy(source, program, code)) {
      const definition = program.defined.get(name);
      if (definition) addSpan(definition);
      const binding = env.get(name);
      if (!binding || seen.has(binding)) continue;
      seen.add(binding);
      addSpan(binding);
      visit(lines.slice(binding.from - 1, binding.to).join("\n"), binding.frame.env);
    }
  };
  visit(source.slice(condition.expr.start, condition.expr.end), condition.frame.env);
  return [...found].sort((a, b) => a - b);
}

const cutOf = ({ logic, side }: NonNullable<Condition["parent"]>): Range => {
  const left = outerOf(logic.left);
  const right = outerOf(logic.right);
  return side === "left" ? { start: left.start, end: right.start } : { start: left.end, end: right.end };
};

function buyCodes(source: string): string[] | null {
  const statements = parseStrategy(source);
  const span = callSpans(source, "buy")[0];
  const program = statements && programOf(statements);
  const found = program && span && program.calls.get(lineAtOffset(source, span.start));
  const when = found && (found.statement.call.named.when ?? found.statement.call.args[0]);
  return program && found && when ? flatten(conditionsOf(when, found.frame, program.definitions)).map((condition) => codeOf(source, condition)) : null;
}

export function without(source: string, owned: Span[], all: Condition[], at: number): string | null {
  const parent = all[at]!.parent;
  if (!parent || all.length < 2 || !isOwned(owned, parent.logic)) return null;
  const cut = cutOf(parent);
  const next = source.slice(0, cut.start) + source.slice(cut.end);
  const expected = all.filter((_, index) => index !== at).map((condition) => codeOf(source, condition));
  const read = buyCodes(next);
  return read && read.length === expected.length && read.every((code, index) => code === expected[index]) ? next : null;
}

export function alone(source: string, program: Program, when: Expr, frame: Frame, condition: Condition): string | null {
  const code = codeOf(source, condition);
  const line = lineAtOffset(source, condition.expr.start);
  const readsAlike = [...namesReadBy(source, program, code)].every((name) => frame.env.get(name) === condition.frame.env.get(name) && (program.defined.get(name)?.from ?? 0) <= line);
  if (!readsAlike) return null;
  const whole = outerOf(when);
  return source.slice(0, whole.start) + code + source.slice(whole.end);
}
