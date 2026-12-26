import { KINDS, type IndicatorSpec, type SpecField } from "./kinds";

export type ScrubField = Extract<SpecField, { type: "int" | "float" | "optionalInt" }> & { readonly step?: number };
export type StepDirection = 1 | -1;

const PX_PER_STEP = 6;
const INT_MIN = 1;
const INT_MAX = 5000;
const INT_PACE_DIVISOR = 25;
const FLOAT_STEP = 0.1;
const FLOAT_DECIMALS = 6;
const SLIDER_INT_MAX = 200;
const SLIDER_FLOAT_MAX = 10;

const stepSize = (field: ScrubField): number => field.step ?? (field.type === "float" ? FLOAT_STEP : 1);
const lowest = (field: ScrubField): number => (field.type === "float" ? stepSize(field) : INT_MIN);
const highest = (field: ScrubField): number => (field.type === "float" ? Number.POSITIVE_INFINITY : field.type === "optionalInt" ? field.max ?? INT_MAX : INT_MAX);

function movedBy(field: ScrubField, from: number, steps: number): number {
  if (steps === 0) return from;
  const moved = Number((from + steps * stepSize(field)).toFixed(FLOAT_DECIMALS));
  return Math.min(highest(field), Math.max(Math.min(lowest(field), from), moved));
}

export function scrubbedNumber(field: ScrubField, from: number, dx: number): number {
  const pace = field.type === "float" ? 1 : Math.max(1, from / INT_PACE_DIVISOR);
  return movedBy(field, from, Math.round((dx / PX_PER_STEP) * pace));
}

export const steppedNumber = (field: ScrubField, from: number, direction: StepDirection): number => movedBy(field, from, direction);

export function sliderRange(field: ScrubField, value: number): { min: number; max: number; step: number } {
  const usual = field.type === "float" ? SLIDER_FLOAT_MAX : field.type === "optionalInt" ? field.max ?? SLIDER_INT_MAX : SLIDER_INT_MAX;
  return { min: Math.min(lowest(field), value), max: Math.max(usual, value), step: stepSize(field) };
}

export function furthestAllowed(field: ScrubField, allowedFrom: number, wanted: number, allowed: (value: number) => boolean): number {
  if (allowed(wanted)) return wanted;
  const direction = Math.sign(wanted - allowedFrom);
  let within = 0;
  let beyond = Math.ceil(Math.abs(wanted - allowedFrom) / stepSize(field));
  while (beyond - within > 1) {
    const middle = Math.floor((within + beyond) / 2);
    if (allowed(movedBy(field, allowedFrom, direction * middle))) within = middle;
    else beyond = middle;
  }
  return movedBy(field, allowedFrom, direction * within);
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
