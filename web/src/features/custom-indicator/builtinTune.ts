import type { Period } from "../../api/generated/Period";
import { scrubField, specNumber, withSpecNumber } from "../../chart/indicators/scrubValue";
import { hasLineWidth, isDashedIndicatorColor, isIndicatorColor, specLines, KINDS, placementsOf, setPartColor, type IndicatorSpec, type Placement } from "../../chart/indicators/kinds";
import { hasLineLooks, lineDashOf, withLineLook, type LineLook } from "../../chart/indicators/lineLook";
import { setIndicatorPlacement, updateIndicator, type ChartSettings, type IndicatorConfig } from "../../chart/settings";
import { builtinSource, type BuiltinSource } from "./builtin";
import { codeNumbers } from "./code/plots";
import type { LookPatch } from "./panelState";
import type { Place } from "./types";

const INT_MAX = 5000;

export type BuiltinChange =
  | { readonly type: "number"; readonly index: number; readonly value: number }
  | { readonly type: "look"; readonly label: string; readonly patch: LookPatch }
  | { readonly type: "place"; readonly place: Place };

export interface NumberBinding {
  readonly configId: string;
  readonly field: string;
  readonly offset: number;
}

export interface BuiltinRef {
  readonly ids: readonly string[];
  readonly clickedId: string;
  readonly period: Period;
}

export const originalsOf = (settings: ChartSettings, ids: readonly string[]): IndicatorConfig[] => settings.indicators.filter((config) => ids.includes(config.id));

export function builtinNow(settings: ChartSettings, { ids, clickedId, period }: BuiltinRef): BuiltinSource | null {
  return builtinSource(originalsOf(settings, ids), period, clickedId);
}

export function numberBindings(configs: readonly IndicatorConfig[], period: Period, clickedId: string): (NumberBinding | null)[] {
  const read = (list: readonly IndicatorConfig[]) => codeNumbers(builtinSource(list, period, clickedId)?.source ?? "").map((number) => number.value);
  const held = read(configs);
  const bindings: (NumberBinding | null)[] = held.map(() => null);
  for (const config of configs) {
    for (const [field, value] of Object.entries(config.spec)) {
      if (typeof value !== "number") continue;
      const moved = read(configs.map((one) => (one === config ? { ...one, spec: withSpecNumber(one.spec, field, value + 1) } : one)));
      if (moved.length !== held.length) continue;
      moved.forEach((number, index) => {
        if (number === held[index]! + 1) bindings[index] ??= { configId: config.id, field, offset: held[index]! - value };
      });
    }
  }
  return bindings;
}

export type SpecCheck = (spec: IndicatorSpec) => boolean;

function tunedNumber(settings: ChartSettings, ref: BuiltinRef, { index, value }: { index: number; value: number }, allows: SpecCheck): ChartSettings | null {
  const bound = numberBindings(originalsOf(settings, ref.ids), ref.period, ref.clickedId)[index];
  const config = bound && settings.indicators.find((one) => one.id === bound.configId);
  if (!bound || !config) return null;
  const field = scrubField(config.spec, bound.field);
  const next = value - bound.offset;
  const whole = field?.type !== "float";
  if (!(next > 0) || (whole && !Number.isInteger(next))) return settings;
  const held = whole ? Math.min(next, INT_MAX) : next;
  if (held === specNumber(config.spec, bound.field)) return settings;
  const spec = withSpecNumber(config.spec, bound.field, held);
  return allows(spec) ? updateIndicator(settings, config.id, { spec }) : settings;
}

function tunedLook(settings: ChartSettings, ref: BuiltinRef, label: string, patch: LookPatch): ChartSettings | null {
  const binding = builtinNow(settings, ref)?.bindings[label];
  const config = binding && settings.indicators.find((one) => one.id === binding.configId);
  if (!binding || !config || patch.view !== undefined) return null;
  const line = hasLineLooks(config.spec.kind) ? specLines(config.spec).find((id) => id === binding.part) : undefined;
  if (patch.dash !== undefined && line === undefined) return null;
  let style = config.style;
  let look: LineLook = patch.dash === undefined ? {} : { dash: patch.dash };
  if (patch.color !== undefined) {
    if (!isIndicatorColor(patch.color)) return null;
    const colors = setPartColor(config.spec, style.colors, binding.part, patch.color);
    if (!colors.includes(patch.color)) return null;
    style = { ...style, colors };
    if (patch.dash === undefined && line !== undefined) {
      const held = lineDashOf(config, line);
      if (isDashedIndicatorColor(patch.color)) look = { ...look, dash: "dashed" };
      else if (held !== "solid") look = { ...look, dash: held };
    }
  }
  if (patch.width !== undefined) {
    if (patch.width === null || !hasLineWidth(config.spec)) return null;
    const width = patch.width as IndicatorConfig["style"]["width"];
    if (line === undefined) style = { ...style, width };
    else look = { ...look, width };
  }
  if (line !== undefined && Object.keys(look).length > 0) style = { ...style, lines: withLineLook(style.lines, [line], look) };
  return updateIndicator(settings, config.id, { style });
}

function tunedPlace(settings: ChartSettings, ref: BuiltinRef, place: Place): ChartSettings | null {
  const configs = originalsOf(settings, ref.ids);
  let next = settings;
  for (const config of configs) {
    const wanted: Placement = place === "auto" ? KINDS[config.spec.kind].place : place === "price" ? "price" : "panel";
    if (!placementsOf(config.spec.kind).includes(wanted)) return null;
    next = setIndicatorPlacement(next, config.id, wanted);
  }
  return next;
}

export function tunedBuiltin(settings: ChartSettings, ref: BuiltinRef, change: BuiltinChange, allows: SpecCheck): ChartSettings | null {
  switch (change.type) {
    case "number":
      return tunedNumber(settings, ref, change, allows);
    case "look":
      return tunedLook(settings, ref, change.label, change.patch);
    case "place":
      return tunedPlace(settings, ref, change.place);
  }
}
