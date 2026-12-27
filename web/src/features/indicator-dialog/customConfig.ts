import { isCustom, type CustomDefinition } from "../../chart/indicators/custom";
import type { ChartSettings, IndicatorConfig } from "../../chart/settings";
import type { LibraryEntry } from "../../stores/customIndicators";
import { usableLabels } from "../custom-indicator/drawnLabels";

export type DrawableEntry = LibraryEntry & { definition: CustomDefinition };

export const isDrawable = (entry: LibraryEntry): entry is DrawableEntry => entry.definition !== null;

export const drawsNothing = (entry: LibraryEntry): boolean => entry.definition !== null && usableLabels(entry.definition).length === 0;

export const nothingToDraw = (name: string): string => `‘${name}’ 지표에는 차트에 그릴 것이 없습니다`;

export const customConfigsOf = (settings: Pick<ChartSettings, "indicators">, indicatorId: string): IndicatorConfig[] =>
  settings.indicators.filter((config) => isCustom(config.spec) && config.spec.indicatorId === indicatorId);
