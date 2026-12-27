import type { Expr } from "../expression";
import { refuse, type Operand } from "./operand";
import type { PinePairInfo } from "./types";

export interface BoundCall {
  readonly name: string;
  readonly positional: number;
  has(param: string): boolean;
  expr(param: string): Expr | null;
  value(param: string): Operand;
  optional(param: string): Operand | null;
  values(): readonly Operand[];
}

export interface PineOutputs {
  readonly single: readonly Operand[];
  readonly bundle: { readonly value: Operand; readonly order: readonly number[] } | null;
}

export interface PinePair extends PinePairInfo {
  readonly variadic?: boolean;
  readonly ignored?: readonly string[];
  readonly emit?: (call: BoundCall) => Operand;
  readonly outputs?: (call: BoundCall) => PineOutputs;
  readonly variable?: () => Operand;
}

export function literalBool(call: BoundCall, param: string, fallback: boolean): boolean {
  const written = call.expr(param);
  if (!written) return fallback;
  const word = written.kind === "name" ? written.name.toLowerCase() : "";
  if (word === "true" || word === "false") return word === "true";
  return refuse(`\`${call.name}\`의 \`${param}\`는 true나 false로 적은 것만 옮길 수 있습니다`);
}
