import { customNameOf, customParamKey, type CustomDefinition } from "../../lib/customDefinition";
import type { ScriptPaintSpec, ScriptParamSpec, ScriptPlotSpec } from "../../wasm/script/script.js";
import type { DayLevelDash } from "../dayLevels";
import type { IndicatorColor, IndicatorSpec } from "./kinds";
import type { AlertColumn, OutputLine } from "./protocol";

export type { CustomDefinition };
export { customParamKey };

export interface CustomSpec {
  kind: "custom";
  indicatorId: string;
  params: Record<string, number>;
  definition: CustomDefinition | null;
}

export const CUSTOM_VIEWS = ["line", "bar", "area", "hidden"] as const;
export type CustomView = (typeof CUSTOM_VIEWS)[number];

export type PlotDash = Exclude<DayLevelDash, "solid">;

export const savedPlotDash = ({ dash, dashed }: { readonly dash?: unknown; readonly dashed?: unknown } = {}): PlotDash | undefined =>
  dash === "dashed" || dash === "dotted" ? dash : dash === undefined && dashed === true ? "dashed" : undefined;

export interface CustomPlotStyle {
  color?: IndicatorColor;
  width?: number;
  view?: CustomView;
  dash?: PlotDash;
}

export type CustomPlotStyles = Readonly<Record<string, CustomPlotStyle>>;

export const plotStyleOf = (styles: CustomPlotStyles | undefined, label: string): CustomPlotStyle | undefined =>
  styles !== undefined && Object.hasOwn(styles, label) ? styles[label] : undefined;

export const coloredByValue = ({ tone }: Pick<ScriptPlotSpec, "tone">, view: CustomView): boolean =>
  view !== "hidden" && (tone === "sign" || (tone === "candle" && view === "bar"));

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

export const drawsBesideLines = ({ marks, fills, paints, numbers }: CustomDefinition): boolean => marks.length + fills.length + paints.length + numbers.length > 0;

const PAINT_DEFAULTS: Record<ScriptPaintSpec["kind"], readonly IndicatorColor[]> = {
  background: ["ind-6", "ind-7", "ind-3", "ind-1"],
  bar_color: ["ind-2", "ind-4", "ind-8", "ind-5"],
};

export function paintColor(paints: readonly ScriptPaintSpec[], { label, kind }: ScriptPaintSpec): IndicatorColor {
  const colors = PAINT_DEFAULTS[kind];
  return colors[Math.max(0, paints.filter((paint) => paint.kind === kind).findIndex((paint) => paint.label === label)) % colors.length]!;
}

export function customOutputs({ plots, marks, fills, paints, numbers }: Pick<CustomDefinition, "plots" | "marks" | "fills" | "paints" | "numbers">): OutputLine[] {
  let column = plots.length;
  const lines: OutputLine[] = plots.map((plot, i) => ({ id: customLineId(plot.label), shift: plot.shift, candle: plot.tone === "candle", column: i, color: plot.colored ? column++ : null }));
  const unshifted = (id: OutputLine["id"]) => lines.push({ id, shift: 0, candle: false, column: column++, color: null });
  for (const { label } of marks) unshifted(`mark:${label}`);
  for (const { label } of fills) {
    unshifted(`fill:${label}:a`);
    unshifted(`fill:${label}:b`);
  }
  for (const { label, kind } of paints) unshifted(`${kind}:${label}`);
  for (const { label } of numbers) lines.push({ id: `number:${label}`, shift: 0, candle: false, column: column++, color: column++ });
  return lines;
}

export function alertOutputs(definition: Pick<CustomDefinition, "plots" | "marks" | "fills" | "paints" | "numbers" | "alerts">): AlertColumn[] {
  const drawn = customOutputs(definition).reduce((columns, line) => columns + (line.color === null ? 1 : 2), 0);
  return definition.alerts.map(({ label }, i) => ({ label, column: drawn + i }));
}

export function customPlot(spec: CustomSpec, lineId: string): ScriptPlotSpec | undefined {
  return spec.definition?.plots.find((plot) => customLineId(plot.label) === lineId);
}

export const paramGrid = (param: ScriptParamSpec): number | null => param.step ?? ([param.value, param.low, param.high].every(Number.isInteger) ? 1 : null);

export function fitParam(param: ScriptParamSpec, value: number): number {
  if (value === param.value) return value;
  const clamped = Math.min(param.high, Math.max(param.low, value));
  const step = paramGrid(param);
  if (step === null) return clamped;
  const at = (steps: number) => Number((param.low + steps * step).toFixed(10));
  const steps = Math.round((clamped - param.low) / step);
  return at(at(steps) > param.high ? steps - 1 : steps);
}

export function paramValue(param: ScriptParamSpec, chosen: Readonly<Record<string, number>>): number {
  const key = customParamKey(param);
  return Object.hasOwn(chosen, key) ? fitParam(param, chosen[key]!) : param.value;
}

export function customParams(spec: CustomSpec): CustomParam[] {
  return (spec.definition?.params ?? []).map((param) => ({
    key: customParamKey(param),
    label: param.label ?? param.name ?? "값",
    value: paramValue(param, spec.params),
    spec: param,
  }));
}

export function storedSpec(spec: IndicatorSpec): IndicatorSpec {
  return isCustom(spec) && spec.definition !== null ? { ...spec, definition: null } : spec;
}
