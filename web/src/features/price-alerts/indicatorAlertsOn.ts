import { useEffect } from "react";
import { alertsOn } from "../../chart/indicators/alertJudge";
import { isCustom } from "../../chart/indicators/custom";
import { resolveCustomIndicators } from "../../chart/indicators/customResolve";
import { chartWindows } from "../../stores/layoutLinks";
import { followCustomIndicators, type LibraryEntry, useCustomIndicators } from "../../stores/customIndicators";
import { useLayoutStore } from "../../stores/layout";

export const anyIndicatorAlertOn = (layout: Parameters<typeof chartWindows>[0], library: readonly LibraryEntry[]): boolean =>
  chartWindows(layout).some((cell) => resolveCustomIndicators(cell.chartSettings.indicators, library).some(alertsOn));

export function useAnyIndicatorAlertOn(): boolean {
  const library = useCustomIndicators((s) => s.entries);
  return useLayoutStore((s) => anyIndicatorAlertOn(s.layout, library));
}

export function useAlertDefinitions(): void {
  const drawsCustom = useLayoutStore((s) => chartWindows(s.layout).some((cell) => cell.chartSettings.indicators.some(({ spec }) => isCustom(spec))));
  useEffect(() => {
    if (drawsCustom) void followCustomIndicators();
  }, [drawsCustom]);
}
