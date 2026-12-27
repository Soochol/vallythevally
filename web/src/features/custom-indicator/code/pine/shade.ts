import type { Expr } from "../expression";
import type { PinePair } from "./call";
import { refuse } from "./operand";
import { bindCall, type PineEnv } from "./translate";

export type Shade = "solid" | "clear";

const shape = (params: readonly string[], ignored: readonly string[] = []): PinePair => ({ ours: "", differs: null, params, ignored });
const INPUT = shape(["defval"], ["title", "tooltip", "inline", "group", "confirm", "display", "active"]);
const MAKERS: Readonly<Record<string, PinePair>> = {
  color: shape(["x"]),
  "color.new": shape(["color", "transp"]),
  "color.rgb": shape(["red", "green", "blue", "transp"]),
  input: INPUT,
  "input.color": INPUT,
};
const FROM_COLOR: Readonly<Record<string, string>> = { color: "x", "color.new": "color", input: "defval", "input.color": "defval" };
const NAMED = new Set(["aqua", "black", "blue", "fuchsia", "gray", "green", "lime", "maroon", "navy", "olive", "orange", "purple", "red", "silver", "teal", "white", "yellow"].map((name) => `color.${name}`));

const MANY = "여러 색을 고르는 배경색·봉 색은 옮길 수 없습니다";
const SHIFTING = "봉마다 달라지는 색으로 칠하는 배경색·봉 색은 옮길 수 없습니다";
const UNKNOWN = "색을 알 수 없는 배경색·봉 색은 옮길 수 없습니다";

function made(node: Expr & { kind: "call" }, env: PineEnv, held: (name: string) => Shade | null): Shade {
  const name = node.callee.kind === "name" ? node.callee.name : "";
  if (name === "color.from_gradient") return refuse(SHIFTING);
  if (!Object.hasOwn(MAKERS, name)) return refuse(UNKNOWN);
  env.callable(name);
  const call = bindCall(MAKERS[name]!, name, node.args, env);
  const source = FROM_COLOR[name];
  const base = source === undefined ? "solid" : shadeOf(call.expr(source) ?? refuse(UNKNOWN), env, held);
  const amounts = ["red", "green", "blue", "transp"].flatMap((param) => call.optional(param) ?? []);
  if (amounts.some((amount) => amount.varies)) refuse(SHIFTING);
  const transp = call.optional("transp")?.atDefault ?? 0;
  return transp >= 100 ? "clear" : base;
}

export function shadeOf(node: Expr, env: PineEnv, held: (name: string) => Shade | null): Shade {
  switch (node.kind) {
    case "conditional":
      return refuse(MANY);
    case "color":
      return node.text.length === 9 && node.text.endsWith("00") ? "clear" : "solid";
    case "call":
      return made(node, env, held);
    case "name": {
      if (node.name === "na") return "clear";
      const known = held(node.name);
      if (known) return known;
      if (NAMED.has(node.name)) {
        env.callable(node.name);
        return "solid";
      }
      if (!node.name.startsWith("color.")) env.name(node.name);
      return refuse(UNKNOWN);
    }
    default:
      return refuse(UNKNOWN);
  }
}

export interface Painted {
  readonly test: Expr;
  readonly when: boolean;
}

export function paintedWhen(node: Expr, env: PineEnv, held: (name: string) => Shade | null): Painted {
  if (node.kind !== "conditional") {
    return refuse(shadeOf(node, env, held) === "solid" ? "조건 없이 칠하는 배경색·봉 색은 옮길 수 없습니다" : "화면에 그리지 않는 색입니다");
  }
  const [then, otherwise] = [shadeOf(node.then, env, held), shadeOf(node.otherwise, env, held)];
  if (then === otherwise) return refuse(then === "solid" ? MANY : "화면에 그리지 않는 색입니다");
  return { test: node.test, when: then === "solid" };
}
