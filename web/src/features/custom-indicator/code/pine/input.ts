import { quoted } from "../plots";
import type { Expr } from "../expression";
import type { BoundCall } from "./call";
import { informs, operand, refuse, type Operand } from "./operand";

const CHOSEN_BOUNDS = informs("최소·최대는 파인 코드에 없어 정한 값입니다");
const OPTIONS = "선택 목록(options)이 있는 입력은 옮길 수 없습니다";
const LONGEST = 5000;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t" };

export const stringValue = (node: Expr | null): string | null =>
  node?.kind === "string" ? node.text.slice(1, -1).replace(/\\(.)/g, (_, char: string) => ESCAPES[char] ?? char) : null;

export const pinnedChoice = (chosen: string) => informs(`차트 설정에서 고르는 값은 ${chosen}로 고정했습니다`);

function constant(call: BoundCall, param: string): number | null {
  if (call.expr(param)?.kind === "list") refuse(OPTIONS);
  const value = call.optional(param);
  if (!value) return null;
  if (value.varies || value.fromInput || value.type !== "number" || value.atDefault === null) refuse(`\`${call.name}\`의 \`${param}\`는 숫자로 적은 것만 옮길 수 있습니다`);
  return value.atDefault;
}

const rounded = (value: number) => Number(value.toPrecision(12));

function chosenBounds(value: number, integer: boolean, step: number | null, min: number | null, max: number | null): { lo: number; hi: number } {
  const reach = Math.max(100, Math.abs(value) * 5);
  if (value <= 0) return { lo: min ?? Math.min(-reach, max ?? 0), hi: max ?? Math.max(reach, (min ?? 0) + 1) };
  if (integer) {
    const lo = min ?? Math.min(1, value);
    return { lo, hi: max ?? Math.max(value, lo + 1, Math.min(Math.max(value * 5, 100), LONGEST)) };
  }
  const lo = min ?? Math.min(value, step ?? 0.1);
  return { lo, hi: max ?? rounded(Math.max(value * 5, lo + 1)) };
}

export function paramInput(call: BoundCall, integer: boolean): Operand {
  if (call.has("options")) refuse(OPTIONS);
  const value = constant(call, "defval");
  if (value === null) refuse(`\`${call.name}\`에 기본값이 없습니다`);
  if (integer && !Number.isInteger(value)) refuse(`\`${call.name}\`의 기본값이 정수가 아닙니다`);
  const [min, max, step] = [constant(call, "minval"), constant(call, "maxval"), constant(call, "step")];
  const { lo, hi } = chosenBounds(value, integer, step, min, max);
  const written = (number: number) => (integer || !Number.isInteger(number) ? String(number) : `${number}.0`);
  const title = stringValue(call.expr("title"));
  const args = [
    written(value),
    written(lo),
    written(hi),
    ...(step !== null && step <= hi - lo ? [`step=${written(step)}`] : []),
    ...(title === null || title.trim() === "" ? [] : [`label=${quoted(title)}`]),
  ];
  return operand(`param(${args.join(", ")})`, { atDefault: value, nonzero: lo > 0, fromInput: true, notes: min === null || max === null ? [CHOSEN_BOUNDS] : [] });
}
