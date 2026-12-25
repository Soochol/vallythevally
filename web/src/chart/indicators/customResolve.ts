import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { IndicatorConfig } from "../settings";
import { CUSTOM_VIEWS, customPlot, isCustom, type CustomDefinition, type CustomPlotStyle, type CustomPlotStyles, type CustomSpec, type CustomView } from "./custom";
import { firstUnusedColor, INDICATOR_COLORS, INDICATOR_TIER_SIZE, isBarLine, isIndicatorColor, type IndicatorColor, type Placement, type PlotLineId } from "./kinds";

export interface CustomLibraryItem {
  readonly id: string;
  readonly definition: CustomDefinition | null;
}

export const defaultPlotColor = (slot: number): IndicatorColor => INDICATOR_COLORS[slot % INDICATOR_TIER_SIZE]!;

export const plotColors = (definition: CustomDefinition, styles: CustomPlotStyles | undefined): IndicatorColor[] =>
  definition.plots.map((plot, slot) => styles?.[plot.label]?.color ?? defaultPlotColor(slot));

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
  return config.style.plots?.[plot.label]?.view ?? plot.view;
}

export const customPlacement = (definition: CustomDefinition, look: CustomIndicatorLook): Placement =>
  (look.place ?? definition.place) === "price" ? "price" : "panel";

const isWidth = (value: number | null): value is 1 | 2 | 3 | 4 | 5 => value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
const isView = (value: string | null): value is CustomView => CUSTOM_VIEWS.some((view) => view === value);

export function customStyle(definition: CustomDefinition, look: CustomIndicatorLook, used: readonly IndicatorColor[]): IndicatorConfig["style"] {
  const taken = [...used];
  const plots: Record<string, CustomPlotStyle> = {};
  for (const plot of definition.plots) {
    const saved = look.plots.find((entry) => entry.label === plot.label);
    const view = isView(saved?.view ?? null) ? (saved!.view as CustomView) : undefined;
    const chosen = isIndicatorColor(saved?.color) ? saved.color : undefined;
    const color = chosen ?? ((view ?? plot.view) === "bar" ? undefined : firstUnusedColor(taken));
    if (color !== undefined) taken.push(color);
    plots[plot.label] = {
      ...(color === undefined ? {} : { color }),
      ...(isWidth(saved?.width ?? null) ? { width: saved!.width as 1 | 2 | 3 | 4 | 5 } : {}),
      ...(view === undefined ? {} : { view }),
    };
  }
  return { colors: [], width: 1, plots };
}
