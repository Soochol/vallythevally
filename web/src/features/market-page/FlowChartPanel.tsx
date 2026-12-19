import { useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import { INDEX_BAR_LIMIT, useMarketFlow, useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedMark, FeedUnavailable, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { FlowPlot, type FlowHover, type LevelBase } from "./FlowPlot";
import { BASE_LINES, intradayChart, periodChart, presentKeys, type FlowChart, type LineKey } from "./cumulativeLines";
import { formatSnapshotDayLabel, MARKET_LABEL } from "./derivedFormat";
import { barsOf } from "./indexBars";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, indexDaysOf, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { formatLevel, pointChangeOf, toneOf } from "./marketFormat";
import { shownToggleLines, type TopSelection } from "./topSelection";

const FLOW_SKELETON = { shape: "chart", minHeight: "var(--mk-flow-total)" } as const;
const PERIOD_OPTIONS = FLOW_PERIODS.map((period) => ({ value: period, label: PERIOD_LABEL[period] }));

export interface FlowPicker {
  onPeriodChange: (next: FlowPeriod) => void;
  onUnitChange: (next: FlowUnit) => void;
}

const levelBaseOf = (index: MarketOverviewIndex): LevelBase => ({ close: index.level - pointChangeOf(index.level, index.changeRate), tone: toneOf(index.changeRate) });

interface Hovering {
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
}

function plotted(chart: FlowChart, selection: TopSelection): LineKey[] {
  const wanted = new Set<LineKey>([...BASE_LINES, ...shownToggleLines(selection)]);
  return presentKeys(chart).filter((key) => wanted.has(key));
}

function FlowChartView({ chart, label, emptyNote, levelsFailed, levelBase, selection, hover, onHover }: { chart: FlowChart | null; label: string; emptyNote: string; levelsFailed: boolean; levelBase?: LevelBase; selection: TopSelection } & Hovering) {
  if (chart === null) return <div className="mk-flow-empty"><EmptyNote>{emptyNote}</EmptyNote></div>;
  return (
    <>
      <FlowPlot chart={chart} shown={plotted(chart, selection)} label={label} levelBase={levelBase} hover={hover} onHover={onHover} />
      {levelsFailed && <p className="mk-hint">지수 선을 받지 못했습니다</p>}
    </>
  );
}

function intradayChartLabel(market: Market, snapshotDay: KstDate | undefined): string {
  return snapshotDay === undefined ? `${MARKET_LABEL[market]} 오늘` : `${MARKET_LABEL[market]} ${formatSnapshotDayLabel(snapshotDay)}`;
}

function TodayFlow({ market, enabled, selection, hover, onHover }: { market: Market; enabled: boolean; selection: TopSelection } & Hovering) {
  const query = useMarketIntraday(market, { enabled });
  const bars = useMarketIndexBars(market, "1m", { enabled });
  const indexPart = useMarketIndex(market, { enabled }).data?.index;
  const levelBase = indexPart?.status === "ok" ? levelBaseOf(indexPart.value) : undefined;
  return (
    <Loaded query={query} label="장중 누적선" skeleton={FLOW_SKELETON}>
      {(flow) => (
        <FlowChartView
          chart={intradayChart(flow.day, flow.points, barsOf(bars.data))}
          label={intradayChartLabel(market, flow.snapshotDay)}
          emptyNote={flow.context.phase === "preMarket" ? "투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다" : "오늘 쌓인 장중 표본이 없습니다"}
          levelsFailed={bars.isError && bars.data === undefined}
          levelBase={levelBase}
          selection={selection}
          hover={hover}
          onHover={onHover}
        />
      )}
    </Loaded>
  );
}

function PeriodFlow({ market, period, unit, enabled, selection, hover, onHover }: { market: Market; period: MarketOverviewPeriod; unit: FlowUnit; enabled: boolean; selection: TopSelection } & Hovering) {
  const query = useMarketFlow(market, period, { enabled });
  const bars = useMarketIndexBars(market, "D", { enabled }, indexDaysOf(period, INDEX_BAR_LIMIT.D));
  return (
    <Loaded query={query} label="기간 누적선" skeleton={FLOW_SKELETON}>
      {(card) => (
        <PartView part={card.investors} onRetry={() => void query.refetch()}>
          {(investors) => (
            <FlowChartView
              chart={periodChart(investors, barsOf(bars.data), unit)}
              label={`${MARKET_LABEL[market]} 최근 ${PERIOD_LABEL[card.period]}`}
              emptyNote="이 기간의 수급 자료가 없습니다"
              levelsFailed={bars.isError && bars.data === undefined}
              selection={selection}
              hover={hover}
              onHover={onHover}
            />
          )}
        </PartView>
      )}
    </Loaded>
  );
}

function hoverText(hover: FlowHover | null): string {
  if (hover === null) return "";
  return hover.level === null ? hover.label : `${hover.label} · 지수 ${formatLevel(hover.level)}`;
}

export function FlowChartPanel({ selection, period, unit, picker, enabled }: { selection: TopSelection; period: FlowPeriod; unit: FlowUnit; picker: FlowPicker; enabled: boolean }) {
  const { market } = selection;
  const periodOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const on = period === "today" ? intradayOn : periodOn;
  const scopeKey = `${market}|${period}|${unit}`;
  const [hovered, setHovered] = useState<{ key: string; hover: FlowHover } | null>(null);
  const hover = hovered !== null && hovered.key === scopeKey ? hovered.hover : null;
  const onHover = (next: FlowHover | null) => setHovered(next === null ? null : { key: scopeKey, hover: next });
  const intraday = useMarketIntraday(market, { enabled: enabled && on && period === "today" }).data;
  const snapshotDay = intraday?.snapshotDay;
  const intradaySource = intraday?.context.source;
  const periodSource = useMarketFlow(market, period === "today" ? "20" : period, { enabled: enabled && on && period !== "today" }).data?.context.source;

  return (
    <section className="mk-flow-panel" aria-label="누적 순매수" data-card="flow">
      <header className="mk-flow-bar">
        <h3>{MARKET_LABEL[market]} 누적 순매수</h3>
        <FeedMark received={period === "today" ? intradaySource : periodSource} />
        {period === "today" && <SnapshotBadge day={snapshotDay} />}
        <span className="mk-hover-text mk-num" data-testid="flow-hover">{hoverText(hover)}</span>
        <span className="mk-card-controls">
          <Segmented
            label="단위"
            mode="pressed"
            size="sm"
            value={period === "today" ? "day" : unit}
            options={FLOW_UNITS.map((value) => ({ value, label: FLOW_UNIT_LABEL[value], disabled: !canUseUnit(period, value) }))}
            onChange={picker.onUnitChange}
          />
          <Segmented
            label="기간"
            mode="pressed"
            size="sm"
            className="mk-flow-period"
            value={period}
            options={PERIOD_OPTIONS}
            onChange={picker.onPeriodChange}
          />
        </span>
      </header>
      {!on ? (
        <FeedUnavailable />
      ) : period === "today" ? (
        <TodayFlow market={market} enabled={enabled} selection={selection} hover={hover} onHover={onHover} />
      ) : (
        <PeriodFlow market={market} period={period} unit={unit} enabled={enabled} selection={selection} hover={hover} onHover={onHover} />
      )}
    </section>
  );
}
