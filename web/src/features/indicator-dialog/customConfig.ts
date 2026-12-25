import { isCustom, type CustomDefinition } from "../../chart/indicators/custom";
import type { ChartSettings, IndicatorConfig } from "../../chart/settings";
import type { LibraryEntry } from "../../stores/customIndicators";

export type DrawableEntry = LibraryEntry & { definition: CustomDefinition };

export const isDrawable = (entry: LibraryEntry): entry is DrawableEntry => entry.definition !== null;

export const customConfigsOf = (settings: Pick<ChartSettings, "indicators">, indicatorId: string): IndicatorConfig[] =>
  settings.indicators.filter((config) => isCustom(config.spec) && config.spec.indicatorId === indicatorId);
