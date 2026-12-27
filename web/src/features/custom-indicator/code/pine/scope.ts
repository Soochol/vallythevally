import { namesIn, type Expr } from "../expression";
import type { PinePair } from "./call";
import type { Handle } from "./draw";
import { paramInput, pinnedChoice } from "./input";
import { isPrice, operand, price, refuse, type Operand } from "./operand";
import { PINE_PAIRS } from "./pairs";
import { callReason, CARRIED_PART, farReason, nameReason, taintReason, UNREADABLE } from "./reasons";
import type { Shade } from "./shade";
import { addNotes, bindCall, pairNotes, translate, type PineEnv, type PineVersion } from "./translate";
import type { CallNode } from "./statement";

export type Binding = { readonly kind: "value"; readonly value: Operand } | { readonly kind: "tainted"; readonly shade: Shade | null } | { readonly kind: "handle"; readonly handle: Handle };

export interface Session {
  readonly version: PineVersion;
  readonly bindings: Map<string, Binding>;
  readonly lastReassign: ReadonlyMap<string, number>;
  readonly rename: (name: string) => string;
  readonly naName: string;
  readonly barName: string;
  readonly done: Set<number>;
  loop: Loop | null;
}

export interface Loop {
  readonly names: ReadonlySet<string>;
  past(name: string, bars: number): Operand;
}

export interface StatementEnv extends PineEnv {
  usedMissing: boolean;
}

const INPUT_TEXT = ["tooltip", "inline", "group", "confirm", "display", "active"];
const inputShape = (params: readonly string[]): PinePair => ({ ours: "param", differs: null, params, ignored: INPUT_TEXT });
const FARTHEST = 2;
const NAMED_INPUT = inputShape(["defval", "title"]);

function numberText(node: Expr | null): string | null {
  if (node?.kind === "number") return node.text;
  return node?.kind === "unary" && node.op === "-" && node.operand.kind === "number" ? node.operand.text : null;
}

export function strictEnv(session: Session): StatementEnv {
  const bindingOf = (name: string) => session.bindings.get(name) ?? session.bindings.get(name.split(".")[0]!);
  const builtin = (name: string) => (session.bindings.has(name) ? null : name);

  const env: StatementEnv = {
    strict: true,
    version: session.version,
    usedMissing: false,
    name(name) {
      const held = bindingOf(name);
      if (held?.kind === "tainted") return refuse(taintReason(name.split(".")[0]!));
      if (held?.kind === "handle") return refuse(`\`${name}\`는 그린 선의 이름이라 값으로 쓸 수 없습니다`);
      if (held) return session.bindings.has(name) ? held.value : refuse(nameReason(name));
      if (isPrice(name)) return price(name);
      const pair = PINE_PAIRS.get(name);
      return pair?.variable ? addNotes(pair.variable(), ...pairNotes(pair)) : refuse(nameReason(name));
    },
    missing() {
      env.usedMissing = true;
      return operand(session.naName, { blank: "some", missingLiteral: true });
    },
    callable(name) {
      if (bindingOf(name)?.kind === "tainted") refuse(taintReason(name.split(".")[0]!));
    },
    foreign(node: CallNode) {
      if (node.callee.kind !== "name") return refuse(UNREADABLE);
      const name = node.callee.name;
      if (name === "input") {
        const call = bindCall(NAMED_INPUT, name, node.args, env);
        const written = numberText(call.expr("defval"));
        return written === null ? refuse("`input`은 숫자로 적은 기본값만 옮길 수 있습니다") : paramInput(call, /^\d+$/.test(written));
      }
      if (name === "input.source" || name === "input.bool") {
        const written = bindCall(NAMED_INPUT, name, node.args, env).expr("defval");
        const chosen = written?.kind === "name" ? written.name : "";
        if (name === "input.source") {
          return isPrice(chosen) && builtin(chosen) ? addNotes(price(chosen), pinnedChoice(chosen)) : refuse("`input.source`의 기본값이 가격 값이 아닙니다");
        }
        if (chosen !== "true" && chosen !== "false") return refuse("`input.bool`의 기본값은 true나 false여야 합니다");
        const text = chosen === "true" ? "True" : "False";
        return operand(text, { type: "bool", notes: [pinnedChoice(text)] });
      }
      return refuse(name.startsWith("input.") ? `\`${name}\` 입력은 옮길 수 없습니다` : callReason(name));
    },
    lag(value, index) {
      const changed = namesIn(value).find((name) => {
        const last = session.lastReassign.get(name);
        return last !== undefined && !session.done.has(last);
      });
      const bars = index.kind === "number" ? index.text : "n";
      if (changed !== undefined) refuse(`\`${changed}[${bars}]\`이 가리키는 값이 파인과 달라집니다`);
    },
    past(value, index) {
      const { loop } = session;
      if (!loop || !namesIn(value).some((name) => loop.names.has(name))) return null;
      if (value.kind !== "name") return refuse(CARRIED_PART);
      const held = env.name(value.name);
      if (index.kind === "number" && Number(index.text) === 0) return held;
      const bars = translate(index, env).constInt;
      if (typeof bars !== "number" || bars < 1) return refuse(CARRIED_PART);
      return bars > FARTHEST ? refuse(farReason(value.name)) : loop.past(value.name, bars);
    },
  };
  return env;
}
