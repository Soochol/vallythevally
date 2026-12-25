import type { IndicatorConfig } from "../settings";
import { customPlot, isCustom, plotStyleOf, type CustomDefinition, type CustomPlotStyles, type CustomSpec, type CustomView } from "./custom";
import { INDICATOR_COLORS, INDICATOR_TIER_SIZE, isBarLine, type IndicatorColor, type PlotLineId } from "./kinds";

export interface CustomLibraryItem {
  readonly id: string;
  readonly definition: CustomDefinition | null;
}

export const defaultPlotColor = (slot: number): IndicatorColor => INDICATOR_COLORS[slot % INDICATOR_TIER_SIZE]!;

export const plotColors = (definition: CustomDefinition, styles: CustomPlotStyles | undefined): IndicatorColor[] =>
  definition.plots.map((plot, slot) => plotStyleOf(styles, plot.label)?.color ?? defaultPlotColor(slot));

const resolvedSpecs = new WeakMap<CustomSpec, WeakMap<CustomDefinition, CustomSpec>>();
const resolvedConfigs = new WeakMap<IndicatorConfig, WeakMap<CustomDefinition, IndicatorConfig>>();

function cached<K extends object, V>(cache: WeakMap<K, WeakMap<CustomDefinition, V>>, key: K, definition: CustomDefinition, make: () => V): V {
  let byDefinition = cache.get(key);
  if (!byDefinition) cache.set(key, byDefinition = new WeakMap());
  let value = byDefinition.get(definition);
  if (value === undefined) byDefinition.set(definition, value = make());
  return value;
}

function resolveOne(config: IndicatorConfig, spec: CustomSpec, definition: CustomDefinition): IndicatorConfig {
  return cached(resolvedConfigs, config, definition, () => ({
    ...config,
    spec: cached(resolvedSpecs, spec, definition, () => ({ ...spec, definition })),
    style: { ...config.style, colors: plotColors(definition, config.style.plots) },
  }));
}

export function resolveCustomIndicators(configs: readonly IndicatorConfig[], library: readonly CustomLibraryItem[]): IndicatorConfig[] {
  return configs.flatMap((config) => {
    const spec = config.spec;
    if (!isCustom(spec)) return [config];
    const definition = library.find((item) => item.id === spec.indicatorId)?.definition;
    return definition ? [resolveOne(config, spec, definition)] : [];
  });
}

export function lineShape(config: IndicatorConfig, id: PlotLineId): CustomView {
  if (!isCustom(config.spec)) return isBarLine(id) ? "bar" : "line";
  const plot = customPlot(config.spec, id);
  if (!plot) return "line";
  return plotStyleOf(config.style.plots, plot.label)?.view ?? plot.view;
}
