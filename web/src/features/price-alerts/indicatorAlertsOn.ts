import { alertsOn } from "../../chart/indicators/alertJudge";
import { resolveCustomIndicators } from "../../chart/indicators/customResolve";
import { chartWindows } from "../../stores/layoutLinks";
import { type LibraryEntry, useCustomIndicators } from "../../stores/customIndicators";
import { useLayoutStore } from "../../stores/layout";

export const anyIndicatorAlertOn = (layout: Parameters<typeof chartWindows>[0], library: readonly LibraryEntry[]): boolean =>
  chartWindows(layout).some((cell) => resolveCustomIndicators(cell.chartSettings.indicators, library).some(alertsOn));

export function useAnyIndicatorAlertOn(): boolean {
  const library = useCustomIndicators((s) => s.entries);
  return useLayoutStore((s) => anyIndicatorAlertOn(s.layout, library));
}
