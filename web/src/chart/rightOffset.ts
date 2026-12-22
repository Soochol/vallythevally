import type { Period } from "../api/generated/Period";
import type { ChartSettings, IndicatorConfig } from "./settings";

export const RIGHT_OFFSET_DEFAULT = 6;
export const RIGHT_OFFSET_MIN = 0;
export const RIGHT_OFFSET_MAX = 100;
export const RIGHT_OFFSET_PRESETS = [0, 3, 6, 12, 24] as const;
export const ICHIMOKU_RIGHT_OFFSET_PAD = 4;
export const ICHIMOKU_RIGHT_OFFSET_MAX = 32;

export function isRightOffset(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= RIGHT_OFFSET_MIN
    && value <= RIGHT_OFFSET_MAX;
}

export function clampRightOffset(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  return Math.min(RIGHT_OFFSET_MAX, Math.max(RIGHT_OFFSET_MIN, Math.round(n)));
}

export function showsWholeHistory(period: Period, visibleBars: number | null): boolean {
  return visibleBars === null && (period === "Y" || period === "Q");
}

export function ichimokuRightOffsetFloor(
  indicators: readonly Pick<IndicatorConfig, "panel" | "visible" | "spec">[],
): number {
  let floor = 0;
  for (const config of indicators) {
    if (config.panel === "price" && config.visible && config.spec.kind === "ichimoku") {
      floor = Math.max(floor, Math.min(config.spec.displacement + ICHIMOKU_RIGHT_OFFSET_PAD, ICHIMOKU_RIGHT_OFFSET_MAX));
    }
  }
  return floor;
}

export function effectiveRightOffset(
  settings: Pick<ChartSettings, "rightOffset" | "indicators">,
): number {
  return Math.max(settings.rightOffset, ichimokuRightOffsetFloor(settings.indicators));
}

export type RightOffsetResolution =
  | { readonly kind: "wholeHistory" }
  | { readonly kind: "ichimoku"; readonly configured: number; readonly bars: number }
  | { readonly kind: "configured"; readonly bars: number };

export function resolveRightOffset(
  period: Period,
  settings: Pick<ChartSettings, "visibleBars" | "rightOffset" | "indicators">,
): RightOffsetResolution {
  if (showsWholeHistory(period, settings.visibleBars)) return { kind: "wholeHistory" };
  const bars = effectiveRightOffset(settings);
  if (bars > settings.rightOffset) {
    return { kind: "ichimoku", configured: settings.rightOffset, bars };
  }
  return { kind: "configured", bars: settings.rightOffset };
}
