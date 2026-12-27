import { LEVEL, namesIn, type Expr } from "../expression";
import { operand, refuse, wrap, type Note, type Operand } from "./operand";
import type { BlockLine } from "./block";
import { convertBranch, unpicked } from "./branch";
import { ALERT_CONDITION, alerted } from "./alert";
import { draw, isDraw, type DrawContext, type Handle } from "./draw";
import { PINE_PAIRS } from "./pairs";
import { callReason, taintReason, UNUSED } from "./reasons";
import type { Binding, Session, StatementEnv } from "./scope";
import type { CallNode, Parsed } from "./statement";
import { addNotes, bindCall, pairNotes, translate } from "./translate";

export interface MovedLine {
  readonly code: string;
  readonly notes: readonly Note[];
  readonly line?: BlockLine;
}

export interface Outcome {
  readonly lines: readonly MovedLine[];
  readonly binds: readonly (readonly [string, Binding])[];
  readonly label: string | null;
  readonly alert: string | null;
  readonly hidden: boolean;
}

export interface Conversion {
  readonly session: Session;
  readonly env: StatementEnv;
  readonly context: DrawContext;
  readonly alerts: ReadonlySet<string>;
  readonly guarded: boolean;
}

const NOT_FRACTIONAL = new Set(["float", "simple", "series", "input"]);
export const INDENT = "    ";
const nothing: Outcome = { lines: [], binds: [], label: null, alert: null, hidden: false };

function held(conversion: Conversion, target: string, value: Operand, types: readonly string[]): readonly [string, Binding] {
  const reassigned = conversion.session.lastReassign.has(target);
  const fractional = types.some((type) => NOT_FRACTIONAL.has(type));
  const constInt = fractional ? null : reassigned && value.constInt !== null ? "unknown" : value.constInt;
  return [target, {
    kind: "value",
    value: operand(conversion.session.rename(target), {
      type: value.type,
      blank: value.blank,
      varies: reassigned || value.varies,
      nonzero: value.nonzero,
      constInt,
      atDefault: reassigned ? null : value.atDefault,
      fromInput: value.fromInput,
      carried: value.carried,
    }),
  }];
}

function drawn(conversion: Conversion, name: string, call: CallNode, target: string | null): Outcome {
  const made = draw(name, call, conversion.context);
  const binds: Outcome["binds"] = target === null || made.handle === null ? [] : [[target, { kind: "handle", handle: made.handle }]];
  if (made.hidden) return { ...nothing, binds, hidden: true };
  return { ...nothing, lines: [{ code: made.code, notes: made.notes }], binds, label: made.label };
}

const calledName = (node: Expr) => (node.kind === "call" && node.callee.kind === "name" ? node.callee.name : null);

function firstBarKept(conversion: Conversion, target: string, name: string, made: Operand): Outcome {
  const kept = { ...made, blank: made.blank === "none" ? made.blank : ("some" as const) };
  const lines = [{ code: `${name} = ${made.text}`, notes: made.notes }, { code: `for ${conversion.session.barName} in bars:`, notes: [] }, { code: `${INDENT}${name} = ${name}`, notes: [] }];
  return { ...nothing, lines, binds: [held(conversion, target, kept, [])] };
}

function declared(conversion: Conversion, parsed: Parsed & { kind: "declare" }): Outcome {
  const { session, env } = conversion;
  const { target, op, persists, types, value } = parsed;
  const drawing = calledName(value);
  if (drawing !== null && isDraw(drawing)) {
    if (op !== "=" || (drawing !== "plot" && drawing !== "hline")) refuse("그린 것을 담는 줄은 `plot`·`hline`만 옮길 수 있습니다");
    return drawn(conversion, drawing, value as CallNode, target === "_" ? null : target);
  }
  if (target === "_") return refuse(UNUSED);
  const name = session.rename(target);
  if (op === "=") {
    const made = translate(value, env);
    if (types.includes("bool") && made.missingLiteral) refuse("참거짓 값에 `na`를 담는 줄은 옮길 수 없습니다");
    if (persists && made.varies && !session.lastReassign.has(target)) return firstBarKept(conversion, target, name, made);
    return { ...nothing, lines: [{ code: `${name} = ${made.text}`, notes: made.notes }], binds: [held(conversion, target, made, types)] };
  }
  const current = session.bindings.get(target);
  if (current?.kind === "tainted") refuse(taintReason(target));
  if (current?.kind !== "value") refuse(`\`${target}\`를 위에서 만들지 않았습니다`);
  if (op === ":=") {
    const made = unpicked(conversion, translate(value, env));
    return { ...nothing, lines: [{ code: `${name} = ${made.text}`, notes: made.notes }], binds: [held(conversion, target, made, types)] };
  }
  const base = op.slice(0, -1);
  const at = { from: value.from, to: value.to, paren: false, depth: value.depth + 1 };
  const made = unpicked(conversion, translate({ kind: "binary", op: base, left: { ...at, kind: "name", name: target, depth: 1 }, right: value, opFrom: value.from, opTo: value.from, ...at }, env));
  const head = `${name} ${base} `;
  const code = base !== "%" && made.text.startsWith(head) ? `${name} ${op} ${made.text.slice(head.length)}` : `${name} = ${made.text}`;
  return { ...nothing, lines: [{ code, notes: made.notes }], binds: [held(conversion, target, made, types)] };
}

function unpacked(conversion: Conversion, { targets, value }: Parsed & { kind: "unpack" }): Outcome {
  const { session, env } = conversion;
  const name = calledName(value);
  if (name === null || value.kind !== "call") return refuse("여러 이름에 나눠 담는 줄은 옮길 수 없습니다");
  env.callable(name);
  const pair = PINE_PAIRS.get(name);
  if (!pair?.outputs) return refuse(pair ? `\`${name}\`는 값 하나만 돌려줍니다` : callReason(name));
  const made = pair.outputs(bindCall(pair, name, value.args, env));
  if (targets.length !== made.single.length) refuse(`\`${name}\`는 값 ${made.single.length}개를 돌려줍니다`);
  const used = targets.map((target, i) => ({ target, value: addNotes(made.single[i]!, ...pairNotes(pair)) })).filter((one) => one.target !== "_");
  if (used.length === 0) refuse("받는 이름이 없습니다");
  if (new Set(used.map((one) => one.target)).size !== used.length) refuse("받는 이름이 겹칩니다");
  const binds = used.map((one) => held(conversion, one.target, one.value, []));
  const { bundle } = made;
  if (bundle && used.length === targets.length) {
    const names = bundle.order.map((i) => session.rename(targets[i]!)).join(", ");
    return { ...nothing, lines: [{ code: `${names} = ${bundle.value.text}`, notes: addNotes(bundle.value, ...pairNotes(pair)).notes }], binds };
  }
  const read = new Set(value.args.flatMap((arg) => namesIn(arg.value)));
  if (used.length > 1 && used.some((one) => read.has(one.target))) refuse("받는 이름이 계산에 다시 쓰여 옮길 수 없습니다");
  return { ...nothing, lines: used.map((one) => ({ code: `${session.rename(one.target)} = ${wrap(one.value, LEVEL.conditional)}`, notes: one.value.notes })), binds };
}

function warned(conversion: Conversion, call: CallNode): Outcome {
  const { line, label } = alerted(call, conversion.env, conversion.alerts);
  return { ...nothing, lines: [line], alert: label };
}

export function convertStatement(conversion: Conversion, parsed: Parsed): Outcome {
  switch (parsed.kind) {
    case "refused":
      return refuse(parsed.reason, parsed.row);
    case "branch":
      return convertBranch(conversion, parsed, convertStatement);
    case "declare":
      return declared(conversion, parsed);
    case "unpack":
      return unpacked(conversion, parsed);
    case "call":
      conversion.env.callable(parsed.name);
      if (parsed.name === ALERT_CONDITION) return warned(conversion, parsed.call);
      return isDraw(parsed.name) ? drawn(conversion, parsed.name, parsed.call, null) : refuse(PINE_PAIRS.has(parsed.name) ? UNUSED : callReason(parsed.name));
  }
}

export function handleOf(session: Session, name: string): Handle {
  const binding = session.bindings.get(name);
  if (binding?.kind === "tainted") return refuse(taintReason(name));
  if (binding?.kind !== "handle") return refuse("`fill`은 위에서 만든 plot·hline 이름 둘을 받아야 옮길 수 있습니다");
  const { handle } = binding;
  const lost = handle.names.find((one) => session.bindings.get(one)?.kind === "tainted");
  if (lost !== undefined) refuse(taintReason(lost));
  const changed = handle.names.find((one) => (session.lastReassign.get(one) ?? -1) > handle.at);
  if (changed !== undefined) refuse(`선을 그린 뒤에 \`${changed}\` 값이 바뀌어 면을 옮길 수 없습니다`);
  return handle;
}
