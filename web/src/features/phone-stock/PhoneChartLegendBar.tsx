import type { Bar } from "../../api/generated/Bar";
import type { ChartSettings, IndicatorConfig } from "../../chart/settings";
import { formatPrice } from "../../lib/format";

export interface PhoneChartLegendBarProps {
  readonly chartSettings: ChartSettings;
  readonly latestBar: Bar | null;
  readonly isIndex: boolean;
}

type VisibleMaIndicator = IndicatorConfig & {
  readonly spec: { readonly kind: "ma"; readonly period: number };
};

export function PhoneChartLegendBar({
  chartSettings,
  latestBar,
  isIndex,
}: PhoneChartLegendBarProps) {
  const maIndicators = chartSettings.indicators.filter(
    (item): item is VisibleMaIndicator => item.visible && item.spec.kind === "ma",
  );

  return (
    <div className="phone-chart-legend-bar num" data-testid="phone-chart-legend-bar">
      <div className="phone-chart-legend-ma">
        {maIndicators.map((item) => {
          const colorToken = item.style.colors[0] ?? "ind-1";
          return (
            <span key={item.id} className="phone-chart-legend-ma-item">
              <span
                aria-hidden="true"
                className="phone-chart-legend-swatch"
                style={{ background: `var(--${colorToken})` }}
              />
              <span>{item.spec.period}</span>
            </span>
          );
        })}
      </div>
      {latestBar !== null && (
        <div className="phone-chart-legend-ohlc">
          <span>
            <em>시</em> {formatPrice(latestBar.o, isIndex)}
          </span>
          <span>
            <em>고</em> {formatPrice(latestBar.h, isIndex)}
          </span>
          <span>
            <em>저</em> {formatPrice(latestBar.l, isIndex)}
          </span>
          <span>
            <em>종</em> {formatPrice(latestBar.c, isIndex)}
          </span>
        </div>
      )}
    </div>
  );
}
