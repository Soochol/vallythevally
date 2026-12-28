import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { CustomPlotStyle, CustomSpec, CustomView } from "../../chart/indicators/custom";
import { coloredByValue, customParamKey, plotStyleOf, savedPlotDash } from "../../chart/indicators/custom";
import { defaultPlotColor } from "../../chart/indicators/customResolve";
import { isIndicatorColor, type Placement } from "../../chart/indicators/kinds";
import { placementOfConfig, type ChartSettings, type IndicatorConfig } from "../../chart/settings";
import type { ScriptIndicator } from "../../wasm/script/script";
import type { LookPatch } from "./panelState";
import type { Place, PlotLook } from "./types";

const panelsInUse = (settings: Pick<ChartSettings, "indicators" | "panels">): ChartSettings["panels"] => settings.panels.filter((panel) => settings.indicators.some((config) => config.panel === panel.id));

export function replaceWithCopy(settings: ChartSettings, originalIds: readonly string[], copy: Omit<IndicatorConfig, "panel" | "visible" | "axis">): ChartSettings {
  const gone = new Set(originalIds);
  const at = settings.indicators.findIndex((config) => gone.has(config.id));
  const first = settings.indicators[at];
  if (!first) return settings;
  const { panel, visible, axis } = first;
  const rest = settings.indicators.filter((config) => !gone.has(config.id));
  const next = { ...settings, indicators: rest.toSpliced(at, 0, { ...copy, panel, visible, ...(axis === undefined ? {} : { axis }) }) };
  return { ...next, panels: panelsInUse(next) };
}

type Arrangement = Pick<ChartSettings, "indicators" | "panels">;

export function restoreOriginals<T extends Arrangement>(settings: T, copyId: string, before: Arrangement, originalIds: readonly string[]): T {
  if (!settings.indicators.some((config) => config.id === copyId)) return settings;
  const indicators = settings.indicators.filter((config) => config.id !== copyId);
  before.indicators.forEach((config, index) => {
    if (originalIds.includes(config.id)) indicators.splice(index, 0, config);
  });
  const panels = [...settings.panels];
  before.panels.forEach((panel, index) => {
    if (!panels.some((held) => held.id === panel.id)) panels.splice(index, 0, panel);
  });
  const next = { ...settings, indicators, panels };
  return { ...next, panels: panelsInUse(next) };
}

export function retuned<T extends Arrangement>(settings: T, before: Arrangement): T {
  const held = new Map(before.indicators.map((config) => [config.id, config]));
  const indicators = settings.indicators.map((config) => held.get(config.id) ?? config);
  const panels = [...settings.panels];
  before.panels.forEach((panel, index) => {
    if (!panels.some((one) => one.id === panel.id)) panels.splice(index, 0, panel);
  });
  const next = { ...settings, indicators, panels };
  return { ...next, panels: panelsInUse(next) };
}

function patchedStyle(style: CustomPlotStyle | undefined, patch: LookPatch): CustomPlotStyle {
  const next: CustomPlotStyle = { ...style };
  if (patch.color !== undefined) {
    if (isIndicatorColor(patch.color)) next.color = patch.color;
    else delete next.color;
  }
  if (patch.width !== undefined) {
    if (patch.width === null) delete next.width;
    else next.width = patch.width;
  }
  if (patch.view !== undefined) {
    if (patch.view === null) delete next.view;
    else next.view = patch.view as CustomView;
  }
  if (patch.dash !== undefined) {
    if (patch.dash === "solid") delete next.dash;
    else next.dash = patch.dash;
  }
  return next;
}

export function patchedPlot(config: IndicatorConfig, label: string, patch: LookPatch): IndicatorConfig["style"] {
  return { ...config.style, plots: { ...config.style.plots, [label]: patchedStyle(plotStyleOf(config.style.plots, label), patch) } };
}

export function patchedParam(spec: CustomSpec, key: string, value: number | null): CustomSpec {
  const { [key]: _previous, ...others } = spec.params;
  return { ...spec, params: value === null ? others : { ...others, [key]: value } };
}

const placeOf = (indicator: ScriptIndicator): Placement => (indicator.place === "price" ? "price" : "panel");

export function followedCode(config: IndicatorConfig, spec: CustomSpec, from: ScriptIndicator, to: ScriptIndicator, auto: boolean): { spec: CustomSpec; placement: Placement | null } {
  const defaults = new Map(from.params.map((param) => [customParamKey(param), param.value]));
  const rewritten = to.params.map(customParamKey).filter((key) => Object.hasOwn(spec.params, key) && defaults.get(key) !== to.params.find((param) => customParamKey(param) === key)!.value);
  const next = rewritten.reduce((held, key) => patchedParam(held, key, null), spec);
  const moves = auto && from.place !== to.place && placementOfConfig(config) === placeOf(from);
  return { spec: next, placement: moves ? placeOf(to) : null };
}

export function plotLooks(indicator: ScriptIndicator, look: CustomIndicatorLook, config: IndicatorConfig | null): PlotLook[] {
  const heldBy = (label: string) => (config ? plotStyleOf(config.style.plots, label) : look.plots.find((entry) => entry.label === label));
  const lines = indicator.plots.map((plot, slot) => {
    const held = heldBy(plot.label);
    const view = held?.view ?? null;
    const toned = plot.colored || coloredByValue(plot, view ?? plot.view);
    const dash = savedPlotDash(held);
    return { label: plot.label, color: held?.color ?? (toned ? null : defaultPlotColor(slot)), width: held?.width ?? null, view, ...(dash === undefined ? {} : { dash }) };
  });
  const shapes = [...indicator.marks, ...indicator.fills, ...indicator.paints, ...indicator.numbers].map(({ label }) => {
    const held = heldBy(label);
    return { label, color: held?.color ?? null, width: null, view: held?.view ?? null };
  });
  return [...lines, ...shapes];
}

export function shownPlace(look: CustomIndicatorLook, config: IndicatorConfig | null): Place {
  if (look.place === null) return "auto";
  if (!config) return look.place;
  return placementOfConfig(config) === "price" ? "price" : "own";
}
