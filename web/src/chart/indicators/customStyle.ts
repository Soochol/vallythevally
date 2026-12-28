import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { IndicatorConfig } from "../settings";
import { CUSTOM_VIEWS, isPlotWidth, savedPlotDash, type CustomDefinition, type CustomPlotStyle, type CustomView } from "./custom";
import { firstUnusedColor, isIndicatorColor, type IndicatorColor, type Placement } from "./kinds";

export const customPlacement = (definition: CustomDefinition, look: CustomIndicatorLook): Placement =>
  definition.plots.length + definition.fills.length === 0 || (look.place ?? definition.place) === "price" ? "price" : "panel";

const isView = (value: string | null): value is CustomView => CUSTOM_VIEWS.some((view) => view === value);

export function customStyle(definition: CustomDefinition, look: CustomIndicatorLook, used: readonly IndicatorColor[]): IndicatorConfig["style"] {
  const taken = [...used];
  const plots: [string, CustomPlotStyle][] = [];
  for (const plot of definition.plots) {
    const saved = look.plots.find((entry) => entry.label === plot.label);
    const view = isView(saved?.view ?? null) ? (saved!.view as CustomView) : undefined;
    const dash = savedPlotDash(saved);
    const chosen = isIndicatorColor(saved?.color) ? saved.color : undefined;
    const color = chosen ?? ((view ?? plot.view) === "bar" || plot.tone === "sign" || plot.colored ? undefined : firstUnusedColor(taken));
    if (color !== undefined) taken.push(color);
    plots.push([plot.label, {
      ...(color === undefined ? {} : { color }),
      ...(isPlotWidth(saved?.width) ? { width: saved.width } : {}),
      ...(view === undefined ? {} : { view }),
      ...(dash === undefined ? {} : { dash }),
    }]);
  }
  for (const { label } of [...definition.marks, ...definition.fills, ...definition.paints, ...definition.numbers]) {
    const saved = look.plots.find((entry) => entry.label === label);
    plots.push([label, {
      ...(isIndicatorColor(saved?.color) ? { color: saved.color } : {}),
      ...(saved?.view === "hidden" ? { view: "hidden" as const } : {}),
    }]);
  }
  return { colors: [], width: 1, plots: Object.fromEntries(plots) };
}
