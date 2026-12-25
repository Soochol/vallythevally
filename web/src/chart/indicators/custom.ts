import { customNameOf, type CustomDefinition } from "../../lib/customDefinition";
import type { ScriptParamSpec, ScriptPlotSpec } from "../../wasm/script/script.js";
import type { LineWidth } from "../settings";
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
  width?: LineWidth;
  view?: CustomView;
}

export type CustomPlotStyles = Readonly<Record<string, CustomPlotStyle>>;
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

export function clampParam(param: ScriptParamSpec, value: number): number {
  return Math.min(param.high, Math.max(param.low, value));
}

export function customParams(spec: CustomSpec): CustomParam[] {
  return (spec.definition?.params ?? []).map((param) => {
    const key = customParamKey(param);
    const chosen = spec.params[key];
    return {
      key,
      label: param.label ?? param.name ?? "값",
      value: chosen === undefined ? param.value : clampParam(param, chosen),
      spec: param,
    };
  });
}

export function usesProgramNet(spec: IndicatorSpec): boolean {
  return isCustom(spec) && spec.definition?.series.includes("program_net") === true;
}

export function storedSpec(spec: IndicatorSpec): IndicatorSpec {
  return isCustom(spec) && spec.definition !== null ? { ...spec, definition: null } : spec;
}
