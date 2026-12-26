import { barOpacityOf, type IndicatorConfig } from "../settings";
import { type FlowView, hasLineWidth, isProgramFlow, isQuoteTotals, isViewedFlow } from "./kinds";

export const THIN_TOTALS_LINE_WIDTH = 1.25;
const FLOW_LINE_WIDTH: Record<FlowView, number> = { area: 1, line: 1.25, oscillator: 1, lineOscillator: 1.5 };
const PROGRAM_FLOW_BAR_OPACITY: Record<FlowView, number> = { area: 1, line: 1, oscillator: 0.95, lineOscillator: 0.38 };

export const isLineOscillator = (config: IndicatorConfig): boolean => isViewedFlow(config.spec) && config.spec.view === "lineOscillator";

export function effectiveBarOpacity(config: IndicatorConfig): number {
  if (isProgramFlow(config.spec)) return PROGRAM_FLOW_BAR_OPACITY[config.spec.view];
  const base = barOpacityOf(config.style, config.spec.kind);
  return isLineOscillator(config) ? Math.max(0.1, Math.round(base * 0.65 * 100) / 100) : base;
}

export function baselineLineWidth(config: IndicatorConfig): number {
  if (isViewedFlow(config.spec)) {
    const chosen = isProgramFlow(config.spec) ? 1 : config.style.width;
    return chosen > 1 ? chosen : FLOW_LINE_WIDTH[config.spec.view];
  }
  if (isQuoteTotals(config.spec)) return config.spec.view === "netLine" ? THIN_TOTALS_LINE_WIDTH : 1;
  return hasLineWidth(config.spec) ? config.style.width : 1;
}
