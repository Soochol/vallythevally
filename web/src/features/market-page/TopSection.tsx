import { useCallback, useMemo, useState } from "react";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useMarketIntraday } from "../../session/marketOverview";
import { useMarketDayState } from "../../stores/marketClosed";
import { useOverviewOn } from "../status/marketFeed";
import { intradayChart, type MarketHover } from "./cumulativeLines";
import { isShortOf, PERIOD_LABEL, type FlowPeriod } from "./flowPeriod";
import { intradayHeadline, periodHeadline } from "./flowStory";
import { DetailLinePicker } from "./DetailLinePicker";
import type { DetailCoverage } from "./flowFigures";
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

const missingDaysNotice = (period: FlowPeriod, receivedDays: number | null): string | undefined =>
  period !== "today" && isShortOf(period, receivedDays) ? `${PERIOD_LABEL[period]} 가운데 ${receivedDays}일치 자료만 있습니다` : undefined;

function coverageTextOf(kospi: DetailCoverage | null, kosdaq: DetailCoverage | null): string | null {
  const shown = [["코스피", kospi], ["코스닥", kosdaq]] as const;
  const texts = shown.flatMap(([label, coverage]) => (coverage === null ? [] : [{ label, days: `${coverage.days}/${coverage.total}일` }]));
  if (texts.length === 0) return null;
  return texts.length === 2 && texts[0]!.days === texts[1]!.days ? texts[0]!.days : texts.map(({ label, days }) => `${label} ${days}`).join(", ");
}

function useTopStory(period: FlowPeriod, enabled: boolean): { readonly headline: string | null; readonly notice: string | undefined } {
  const today = period === "today";
  const intradayOn = useOverviewOn("intradayFlow");
  const intraday = useMarketIntraday("kospi", { enabled: enabled && intradayOn && today }).data;
  const { figures, receivedDays } = useFlowFigures("kospi", period, enabled);
  const { session } = useMarketDayState(useMarketSessionSeconds(enabled, false));
  const headline = useMemo(() => {
    if (!today) return periodHeadline(figures, period, receivedDays);
    const chart = intraday === undefined ? null : intradayChart(intraday.day, intraday.points, []);
    return chart === null ? null : intradayHeadline(chart, session === "regular" && intraday?.snapshotDay === undefined);
  }, [today, figures, period, receivedDays, intraday, session]);
  return { headline, notice: missingDaysNotice(period, receivedDays) };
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
  const { headline, notice } = useTopStory(period, enabled);
  const kospi = useFlowFigures("kospi", period, enabled);
  const kosdaq = useFlowFigures("kosdaq", period, enabled);
  const coverage = coverageTextOf(kospi.detailCoverage, kosdaq.detailCoverage);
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
      notice={notice}
      actions={<PeriodPicker {...picker} />}
      meta={coverage === null ? undefined : <>세부 주체는 <span className="mk-num" data-testid="institution-detail-coverage">{coverage}</span>만 있음</>}
    >
      <DetailLinePicker figures={{ kospi: kospi.figures, kosdaq: kosdaq.figures }} selection={selection} />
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
