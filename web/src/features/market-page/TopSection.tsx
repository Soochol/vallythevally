import { useCallback, useMemo, useState } from "react";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useMarketIntraday } from "../../session/marketOverview";
import { useMarketDayState } from "../../stores/marketClosed";
import { useOverviewOn } from "../status/marketFeed";
import { intradayChart, type MarketHover } from "./cumulativeLines";
import { PERIOD_LABEL, type FlowPeriod } from "./flowPeriod";
import { intradayHeadline, periodHeadline } from "./flowStory";
import { FuturesMarketCard, SpotMarketCard } from "./MarketCard";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { PeriodPicker, type PeriodPickerProps } from "./PeriodPicker";
import type { TopSelectionControls } from "./topSelection";
import { useFlowFigures } from "./useFlowFigures";

const TOP = sectionOf("top");

function sameMarketHover(a: MarketHover, b: MarketHover): boolean {
  if (a.kind !== b.kind || a.source !== b.source) return false;
  if (a.kind === "time" && b.kind === "time") return a.at === b.at && a.night === b.night;
  if (a.kind === "date" && b.kind === "date") return a.date === b.date;
  return false;
}

function useTopHeadline(period: FlowPeriod, enabled: boolean): string | null {
  const today = period === "today";
  const intradayOn = useOverviewOn("intradayFlow");
  const intraday = useMarketIntraday("kospi", { enabled: enabled && intradayOn && today }).data;
  const { figures } = useFlowFigures("kospi", period, enabled);
  const { session } = useMarketDayState(useMarketSessionSeconds(enabled, false));
  return useMemo(() => {
    if (!today) return periodHeadline(figures, period);
    const chart = intraday === undefined ? null : intradayChart(intraday.day, intraday.points, []);
    return chart === null ? null : intradayHeadline(chart, session === "regular" && intraday?.snapshotDay === undefined);
  }, [today, figures, period, intraday, session]);
}

export function TopSection({
  selection,
  picker,
  enabled,
}: {
  selection: TopSelectionControls;
  picker: PeriodPickerProps;
  enabled: boolean;
}) {
  const { period, unit } = picker;
  const headline = useTopHeadline(period, enabled);
  const scopeKey = `${period}|${unit}`;
  const [hovered, setHovered] = useState<{ scope: string; hover: MarketHover } | null>(null);
  const hover = hovered !== null && hovered.scope === scopeKey ? hovered.hover : null;
  const onHover = useCallback(
    (next: MarketHover | null) => {
      setHovered((prev) => {
        if (next === null) return prev === null ? prev : null;
        if (prev !== null && prev.scope === scopeKey && sameMarketHover(prev.hover, next)) return prev;
        return { scope: scopeKey, hover: next };
      });
    },
    [scopeKey],
  );

  return (
    <MarketSection
      section={TOP}
      headline={headline}
      lead={period === "today" ? "선은 오늘 쌓인 투자자별 순매수입니다. 한 그래프에 손을 올리면 세 그래프가 같은 시각을 보입니다." : `선은 최근 ${PERIOD_LABEL[period]} 동안 쌓인 투자자별 순매수입니다.`}
      actions={<PeriodPicker {...picker} />}
    >
      <div
        className="mk-three"
        data-testid="market-three-up"
        onPointerLeave={() => setHovered(null)}
      >
        <SpotMarketCard
          market="kospi"
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          enabled={enabled}
        />
        <SpotMarketCard
          market="kosdaq"
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          enabled={enabled}
        />
        <FuturesMarketCard
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          enabled={enabled}
        />
      </div>
    </MarketSection>
  );
}
