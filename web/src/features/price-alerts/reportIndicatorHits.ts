import type { IndicatorAlertHit } from "../../chart/indicators/alertJudge";
import { isCustom } from "../../chart/indicators/custom";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { claimIndicatorHits, type NamedIndicatorHit } from "../../stores/indicatorAlerts";
import { useLayoutStore } from "../../stores/layout";
import { chartWindows } from "../../stores/layoutLinks";
import { isVisitor } from "../../stores/persist";

export function namedHits(configs: readonly IndicatorConfig[], nameOf: (symbol: string) => string, hits: readonly IndicatorAlertHit[]): NamedIndicatorHit[] {
  return hits.map(({ symbol, period, t, indicatorId, label }) => {
    const spec = configs.find((config) => config.id === indicatorId)?.spec;
    return { symbol, name: nameOf(symbol), period, indicator: spec && isCustom(spec) ? spec.indicatorId : indicatorId, label, t };
  });
}

export function reportIndicatorHits(cellId: WindowId, nameOf: (symbol: string) => string, hits: readonly IndicatorAlertHit[]): void {
  if (isVisitor() || !matchMedia(DESKTOP_QUERY).matches) return;
  const cell = chartWindows(useLayoutStore.getState().layout).find((one) => one.id === cellId);
  void claimIndicatorHits(namedHits(cell?.chartSettings.indicators ?? [], nameOf, hits));
}
