import type { FinancialPeriod } from "../../api/generated/FinancialPeriod";
import type { Period } from "../../api/generated/Period";
import type { ChartSettings, IndicatorConfig, Panel } from "../settings";
import { isIntraday } from "../../lib/time";
import { useCustomIndicators } from "../../stores/customIndicators";
import { resolveCustomIndicators, type CustomLibraryItem } from "./customResolve";
import { isFinancial, isQuote } from "./kinds";
import { readsFinancials, usesFamily } from "./materials";

export interface FinancialRequest {
  period: FinancialPeriod;
  enabled: boolean;
}

const drawsQuotes = (period: Period, stock: boolean) => stock && isIntraday(period);

export function chartIndicators(settings: Pick<ChartSettings, "indicators">, period: Period, stock = true, library: readonly CustomLibraryItem[] = useCustomIndicators.getState().entries): IndicatorConfig[] {
  return resolveCustomIndicators(settings.indicators, library).filter((c) => {
    if (isFinancial(c.spec)) return readsFinancials(period);
    if (isQuote(c.spec)) return drawsQuotes(period, stock);
    return true;
  });
}

export function chartPanels(settings: Pick<ChartSettings, "indicators" | "panels">, period: Period, stock = true, library?: readonly CustomLibraryItem[]): Panel[] {
  const configs = chartIndicators(settings, period, stock, library);
  return settings.panels.filter((p) => configs.some((c) => c.panel === p.id));
}

export function financialRequest(period: Period, settings: Pick<ChartSettings, "indicators">, library?: readonly CustomLibraryItem[]): FinancialRequest {
  return {
    period: period === "Y" ? "Y" : "Q",
    enabled: readsFinancials(period) && chartIndicators(settings, period, true, library).some((c) => (isFinancial(c.spec) || usesFamily(c.spec, "financial")) && c.visible),
  };
}
