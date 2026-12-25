import { customNameOf, type CustomDefinition } from "../../lib/customDefinition";
import type { ScriptParamSpec, ScriptPlotSpec } from "../../wasm/script/script.js";
import type { IndicatorColor, IndicatorSpec } from "./kinds";

export type { CustomDefinition };

export interface CustomSpec {
  kind: "custom";
  indicatorId: string;
  params: Record<string, number>;
  definition: CustomDefinition | null;
}

export const CUSTOM_VIEWS = ["line", "bar", "area", "hidden"] as const;
export type CustomView = (typeof CUSTOM_VIEWS)[number];

export interface CustomPlotStyle {
  color?: IndicatorColor;
  width?: number;
  view?: CustomView;
  dashed?: boolean;
}

export type CustomPlotStyles = Readonly<Record<string, CustomPlotStyle>>;

export const plotStyleOf = (styles: CustomPlotStyles | undefined, label: string): CustomPlotStyle | undefined =>
  styles !== undefined && Object.hasOwn(styles, label) ? styles[label] : undefined;

export const isPlotWidth = (value: unknown): value is number => typeof value === "number" && value >= 1 && value <= 5;

export type CustomLineId = `plot:${string}`;

export interface CustomParam {
  key: string;
  label: string;
  value: number;
  spec: ScriptParamSpec;
}

export const CUSTOM_FALLBACK_NAME = "내 지표";

export function isCustom(spec: IndicatorSpec): spec is CustomSpec {
  return spec.kind === "custom";
}

export const hasCustomIndicator = (configs: readonly { readonly spec: IndicatorSpec }[]): boolean => configs.some((config) => isCustom(config.spec));

export function customName(spec: CustomSpec): string {
  return spec.definition?.name ?? customNameOf(spec.indicatorId) ?? CUSTOM_FALLBACK_NAME;
}

export function customTitle(spec: CustomSpec): string {
  return [customName(spec), ...customParams(spec).map(({ value }) => String(value))].join(" ");
}

export function customLineId(label: string): CustomLineId {
  return `plot:${label}`;
}

export function customLineIds(spec: CustomSpec): CustomLineId[] {
  return spec.definition?.plots.map((plot) => customLineId(plot.label)) ?? [];
}

export function customPlot(spec: CustomSpec, lineId: string): ScriptPlotSpec | undefined {
  return spec.definition?.plots.find((plot) => customLineId(plot.label) === lineId);
}

export function customParamKey(param: ScriptParamSpec): string {
  return param.name ?? `#${param.id}`;
}

const FINE_STEPS = 100;

const isWholeParam = (param: ScriptParamSpec): boolean => [param.value, param.low, param.high].every(Number.isInteger);

const gridOf = (param: ScriptParamSpec): number | null => param.step ?? (isWholeParam(param) ? 1 : null);

export function paramStep(param: ScriptParamSpec): number {
  return gridOf(param) ?? (param.high - param.low) / FINE_STEPS;
}

export function fitParam(param: ScriptParamSpec, value: number): number {
  if (value === param.value) return value;
  const clamped = Math.min(param.high, Math.max(param.low, value));
  const step = gridOf(param);
  if (step === null) return clamped;
  const exact = (at: number) => Number(at.toFixed(10));
  const snapped = exact(param.low + Math.round((clamped - param.low) / step) * step);
  return snapped > param.high ? exact(snapped - step) : snapped;
}

export function paramValue(param: ScriptParamSpec, chosen: Readonly<Record<string, number>>): number {
  const key = customParamKey(param);
  return Object.hasOwn(chosen, key) ? fitParam(param, chosen[key]!) : param.value;
}

export function paramProblem(param: ScriptParamSpec, text: string): string | null {
  const { low, high } = param;
  const value = Number(text);
  if (text.trim() === "" || !(value >= low && value <= high)) return `${low}~${high} 사이여야 합니다.`;
  if (fitParam(param, value) === value) return null;
  const step = gridOf(param);
  return step === 1 && Number.isInteger(low) ? `${low}~${high} 사이의 정수여야 합니다.` : `${low}부터 ${step} 간격이어야 합니다.`;
}

export function chosenParams(spec: CustomSpec): Record<string, number> {
  return Object.fromEntries(customParams(spec).filter(({ key }) => Object.hasOwn(spec.params, key)).map(({ key, value }) => [key, value]));
}

export function customParams(spec: CustomSpec): CustomParam[] {
  return (spec.definition?.params ?? []).map((param) => ({
    key: customParamKey(param),
    label: param.label ?? param.name ?? "값",
    value: paramValue(param, spec.params),
    spec: param,
  }));
}

const keptOutOfStorage = new Set<string>();

export function keepOutOfStorage(indicatorId: string, out: boolean): void {
  if (out) keptOutOfStorage.add(indicatorId);
  else keptOutOfStorage.delete(indicatorId);
}

export const isKeptOutOfStorage = (spec: IndicatorSpec): boolean => isCustom(spec) && keptOutOfStorage.has(spec.indicatorId);

export function usesProgramNet(spec: IndicatorSpec): boolean {
  return isCustom(spec) && spec.definition?.series.includes("program_net") === true;
}

export function storedSpec(spec: IndicatorSpec): IndicatorSpec {
  return isCustom(spec) && spec.definition !== null ? { ...spec, definition: null } : spec;
}
