import { isCustom, type CustomDefinition, type CustomSpec } from "../../chart/indicators/custom";
import { customPlacement, customStyle } from "../../chart/indicators/customResolve";
import type { Placement } from "../../chart/indicators/kinds";
import type { ChartSettings, IndicatorConfig } from "../../chart/settings";
import type { LibraryEntry } from "../../stores/customIndicators";
import { usedColors } from "./indicatorForm";

export type DrawableEntry = LibraryEntry & { definition: CustomDefinition };

export const isDrawable = (entry: LibraryEntry): entry is DrawableEntry => entry.definition !== null;

export const customConfigsOf = (settings: Pick<ChartSettings, "indicators">, indicatorId: string): IndicatorConfig[] =>
  settings.indicators.filter((config) => isCustom(config.spec) && config.spec.indicatorId === indicatorId);

export function newCustomIndicator(entry: DrawableEntry, others: readonly IndicatorConfig[]): { spec: CustomSpec; style: IndicatorConfig["style"]; placement: Placement } {
  return {
    spec: { kind: "custom", indicatorId: entry.id, params: {}, definition: null },
    style: customStyle(entry.definition, entry.look, usedColors(others)),
    placement: customPlacement(entry.definition, entry.look),
  };
}
