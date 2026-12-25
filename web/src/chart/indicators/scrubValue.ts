import { KINDS, type IndicatorSpec, type SpecField } from "./kinds";

export type ScrubField = Extract<SpecField, { type: "int" | "float" | "optionalInt" }>;
export type StepDirection = 1 | -1;

const PX_PER_UNIT = 6;
const INT_MIN = 1;
const INT_MAX = 5000;
const INT_PACE_DIVISOR = 25;
const FLOAT_UNIT = 0.1;
const FLOAT_DECIMALS = 10;

const clampInt = (field: ScrubField, value: number): number =>
  Math.min(field.type === "optionalInt" ? field.max ?? INT_MAX : INT_MAX, Math.max(INT_MIN, Math.round(value)));

const clampFloat = (value: number): number => Math.max(FLOAT_UNIT, Math.round(value * FLOAT_DECIMALS) / FLOAT_DECIMALS);

export function scrubbedNumber(field: ScrubField, from: number, dx: number): number {
  const units = dx / PX_PER_UNIT;
  if (field.type === "float") return clampFloat(from + units * FLOAT_UNIT);
  return clampInt(field, from + units * Math.max(1, from / INT_PACE_DIVISOR));
}

export function steppedNumber(field: ScrubField, from: number, direction: StepDirection): number {
  if (field.type === "float") return clampFloat(from + direction * FLOAT_UNIT);
  return clampInt(field, from + direction);
}

export function scrubField(spec: IndicatorSpec, key: string): ScrubField | null {
  const field = KINDS[spec.kind].fields.find((candidate) => candidate.key === key);
  return field && (field.type === "int" || field.type === "float" || field.type === "optionalInt") ? field : null;
}

export function specNumber(spec: IndicatorSpec, key: string): number | null {
  const value: unknown = (spec as unknown as Record<string, unknown>)[key];
  return typeof value === "number" ? value : null;
}

export const withSpecNumber = (spec: IndicatorSpec, key: string, value: number): IndicatorSpec =>
  ({ ...spec, [key]: value }) as IndicatorSpec;
