import { indicatorCssColor, shownColor } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import { TextButton } from "../ui/WindowRows";
import { QUICK_MA_PERIODS } from "./model";

export function MaPeriodButtons({ lines, chartBg, onToggle }: {
  lines: readonly IndicatorConfig[];
  chartBg: string;
  onToggle(period: number): void;
}) {
  return (
    <span role="group" aria-label="이동평균 기간" className="ia-ma-chips">
      {QUICK_MA_PERIODS.map((period) => {
        const line = lines.find((item) => item.spec.kind === "ma" && item.spec.period === period);
        return (
          <TextButton
            key={period}
            className="ia-ma-chip"
            pressed={line !== undefined}
            aria-label={`이동평균 ${period}`}
            onClick={() => onToggle(period)}
          >
            {line && <span aria-hidden="true" className="ia-ma-dot" style={{ background: indicatorCssColor(shownColor(line.spec, line.style.colors), chartBg) }} />}
            {period}
          </TextButton>
        );
      })}
    </span>
  );
}
