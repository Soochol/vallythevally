import { type ReactNode, useState } from "react";
import type { Broker } from "../../api/generated/Broker";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import { INDEX_BAR_LIMIT, useMarketFlow, useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { Skeleton } from "../overlay/State";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedMark, FeedUnavailable, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { FlowPlot, type FlowHover, type LevelBase } from "./FlowPlot";
import { FuturesStatusTag, useFuturesIntraday } from "./FuturesStatusTag";
import {
  BASE_LINES,
  futuresIntradayChart,
  futuresNightChart,
  futuresPeriodChart,
  intradayChart,
  periodChart,
  presentKeys,
  type FlowChart,
  type LineKey,
} from "./cumulativeLines";
import { formatSnapshotDayLabel, MARKET_LABEL } from "./derivedFormat";
import {
  formatContractMonthLabel,
  formatLedgerCoverage,
  FUTURES_PERIOD_OPTIONS,
  FUTURES_SESSION_OPTIONS,
  type FuturesFlowPeriod,
} from "./futuresModel";
import { barsOf } from "./indexBars";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, indexDaysOf, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { formatLevel, pointChangeOf, toneOf } from "./marketFormat";
import { effectiveFuturesSession, shownToggleLines, type TopSelection, type TopSelectionControls } from "./topSelection";

const FLOW_SKELETON = { shape: "chart", minHeight: "var(--mk-flow-total)" } as const;
const PERIOD_OPTIONS = FLOW_PERIODS.map((period) => ({ value: period, label: PERIOD_LABEL[period] }));
const FUTURES_LINE_LABELS: Partial<Record<LineKey, string>> = { institution: "기관" };

export interface FlowPicker {
  onPeriodChange: (next: FlowPeriod) => void;
  onUnitChange: (next: FlowUnit) => void;
}

const levelBaseOf = (index: MarketOverviewIndex): LevelBase => ({
  close: index.level - pointChangeOf(index.level, index.changeRate),
  tone: toneOf(index.changeRate),
});

interface Hovering {
  hover: FlowHover | null;
  onHover: (next: FlowHover | null) => void;
}

function plotted(chart: FlowChart, selection: TopSelection): LineKey[] {
  const wanted = new Set<LineKey>([...BASE_LINES, ...shownToggleLines(selection)]);
  return presentKeys(chart).filter((key) => wanted.has(key));
}

function FlowChartView({
  chart,
  label,
  emptyNote,
  levelsFailed,
  levelBase,
  selection,
  hover,
  onHover,
}: {
  chart: FlowChart | null;
  label: string;
  emptyNote: string;
  levelsFailed: boolean;
  levelBase?: LevelBase;
  selection: TopSelection;
} & Hovering) {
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

function futuresIntradayLabel(snapshotDay: KstDate | undefined): string {
  return snapshotDay === undefined ? "코스피200 선물 오늘" : `코스피200 선물 ${formatSnapshotDayLabel(snapshotDay)}`;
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

function PeriodFlow({
  market,
  period,
  unit,
  enabled,
  selection,
  hover,
  onHover,
}: {
  market: Market;
  period: MarketOverviewPeriod;
  unit: FlowUnit;
  enabled: boolean;
  selection: TopSelection;
} & Hovering) {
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

function FuturesTodayFlow({ enabled, hover, onHover }: { enabled: boolean } & Hovering) {
  const query = useMarketIntraday("kospi", { enabled });
  return (
    <Loaded query={query} label="선물 장중 누적선" skeleton={FLOW_SKELETON}>
      {(flow) => {
        const chart = futuresIntradayChart(flow.day, flow.points);
        if (chart === null) {
          const emptyNote =
            flow.context.phase === "preMarket"
              ? "코스피200 선물 주간 시세·수급은 08:45 개시 후 집계합니다"
              : "오늘 쌓인 선물 장중 표본이 없습니다";
          return <div className="mk-flow-empty"><EmptyNote>{emptyNote}</EmptyNote></div>;
        }
        const shown = BASE_LINES.filter((key) => chart.series[key].length > 0);
        const levelBase =
          flow.futuresQuote === undefined
            ? undefined
            : { close: flow.futuresQuote.basePrice, tone: toneOf(flow.futuresQuote.change) };
        return (
          <FlowPlot
            chart={chart}
            shown={shown}
            label={futuresIntradayLabel(flow.snapshotDay)}
            levelLabel="선물 가격"
            levelDecimals={2}
            lineLabels={FUTURES_LINE_LABELS}
            levelBase={levelBase}
            hover={hover}
            onHover={onHover}
          />
        );
      }}
    </Loaded>
  );
}

function FuturesNightFlow({ enabled, hover, onHover }: { enabled: boolean } & Hovering) {
  const query = useMarketIntraday("kospi", { enabled });
  return (
    <Loaded query={query} label="선물 야간 시세" skeleton={FLOW_SKELETON}>
      {(flow) => {
        const night = flow.futuresNight;
        const chart = night === undefined ? null : futuresNightChart(night);
        if (night === undefined || chart === null) {
          return <div className="mk-flow-empty"><EmptyNote>쌓인 야간 선물 시세가 없습니다</EmptyNote></div>;
        }
        return (
          <FlowPlot
            chart={chart}
            shown={[]}
            label="코스피200 선물 야간"
            levelLabel="야간 선물 가격"
            levelDecimals={2}
            levelBase={{ close: night.quote.basePrice, tone: toneOf(night.quote.change) }}
            flowEmptyMessage="야간 수급 없음"
            hover={hover}
            onHover={onHover}
          />
        );
      }}
    </Loaded>
  );
}

function FuturesPeriodFlow({
  period,
  enabled,
  hover,
  onHover,
}: {
  period: Exclude<FuturesFlowPeriod, "today">;
  enabled: boolean;
} & Hovering) {
  const query = useMarketFlow("kospi", period, { enabled });
  return (
    <Loaded query={query} label="선물 기간 누적선" skeleton={FLOW_SKELETON}>
      {(card) => {
        if (card.period !== period) {
          return <Skeleton label="선물 기간 누적선을 받는 중" shape={FLOW_SKELETON.shape} minHeight={FLOW_SKELETON.minHeight} />;
        }
        if (card.futures === undefined) {
          return <div className="mk-flow-empty"><EmptyNote>선물 기간 수급 자료가 없습니다</EmptyNote></div>;
        }
        if (card.futures.status === "failed") {
          return <div className="mk-flow-empty"><EmptyNote>{card.futures.error.message}</EmptyNote></div>;
        }
        const { days, coverageDays } = card.futures.value;
        const chart = futuresPeriodChart(days);
        if (chart === null) {
          return (
            <div className="mk-flow-empty">
              <EmptyNote>{`원장 ${formatLedgerCoverage(coverageDays, period)} · 쌓인 일별 선물 수급이 없습니다`}</EmptyNote>
            </div>
          );
        }
        return (
          <FlowPlot
            chart={chart}
            shown={BASE_LINES}
            label={`코스피200 선물 최근 ${PERIOD_LABEL[period]}`}
            lineLabels={FUTURES_LINE_LABELS}
            hover={hover}
            onHover={onHover}
          />
        );
      }}
    </Loaded>
  );
}

function hoverText(hover: FlowHover | null, levelPrefix: string): string {
  if (hover === null) return "";
  return hover.level === null ? hover.label : `${hover.label} · ${levelPrefix} ${formatLevel(hover.level)}`;
}

function FlowPanelShell({
  title,
  source,
  badges,
  controls,
  scopeKey,
  hoverPrefix,
  on,
  children,
}: {
  title: string;
  source: Broker | undefined;
  badges?: ReactNode;
  controls: ReactNode;
  scopeKey: string;
  hoverPrefix: string;
  on: boolean;
  children: (hovering: Hovering) => ReactNode;
}) {
  const [hovered, setHovered] = useState<{ key: string; hover: FlowHover } | null>(null);
  const hover = hovered !== null && hovered.key === scopeKey ? hovered.hover : null;
  const onHover = (next: FlowHover | null) => setHovered(next === null ? null : { key: scopeKey, hover: next });

  return (
    <section className="mk-flow-panel" aria-label="누적 순매수" data-card="flow">
      <header className="mk-flow-bar">
        <h3>{title}</h3>
        <FeedMark received={source} />
        {badges}
        <span className="mk-hover-text mk-num" data-testid="flow-hover">{hoverText(hover, hoverPrefix)}</span>
        <span className="mk-card-controls">{controls}</span>
      </header>
      {!on ? <FeedUnavailable /> : children({ hover, onHover })}
    </section>
  );
}

function SpotFlowChartPanel({
  selection,
  period,
  unit,
  picker,
  enabled,
}: {
  selection: TopSelectionControls;
  period: FlowPeriod;
  unit: FlowUnit;
  picker: FlowPicker;
  enabled: boolean;
}) {
  const { market } = selection;
  const periodOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const on = period === "today" ? intradayOn : periodOn;
  const intraday = useMarketIntraday(market, { enabled: enabled && on && period === "today" }).data;
  const snapshotDay = intraday?.snapshotDay;
  const intradaySource = intraday?.context.source;
  const periodFlowData = useMarketFlow(market, period === "today" ? "20" : period, { enabled: enabled && on && period !== "today" }).data;
  const periodSource = period !== "today" && periodFlowData?.period === period ? periodFlowData.context.source : undefined;

  return (
    <FlowPanelShell
      title={`${MARKET_LABEL[market]} 누적 순매수`}
      source={period === "today" ? intradaySource : periodSource}
      badges={period === "today" ? <SnapshotBadge day={snapshotDay} /> : undefined}
      scopeKey={`${market}|${period}|${unit}`}
      hoverPrefix="지수"
      on={on}
      controls={
        <>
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
        </>
      }
    >
      {(hovering) =>
        period === "today" ? (
          <TodayFlow market={market} enabled={enabled} selection={selection} {...hovering} />
        ) : (
          <PeriodFlow market={market} period={period} unit={unit} enabled={enabled} selection={selection} {...hovering} />
        )
      }
    </FlowPanelShell>
  );
}

function FuturesFlowChartPanel({
  selection,
  enabled,
}: {
  selection: TopSelectionControls;
  enabled: boolean;
}) {
  const period = selection.futuresPeriod;
  const periodOn = useOverviewOn("flow");
  const { intraday, intradayOn, dayStatus, nightStatus, autoSession, snapshotDay } = useFuturesIntraday(enabled && period === "today");
  const viewedSession = effectiveFuturesSession(selection.futuresSessionOverride, autoSession);
  const on = period === "today" ? intradayOn : periodOn;
  const periodFlowData = useMarketFlow("kospi", period === "today" ? "20" : period, { enabled: enabled && on && period !== "today" }).data;
  const periodCard = period !== "today" && periodFlowData?.period === period ? periodFlowData : undefined;
  const activeQuote = viewedSession === "night" ? intraday?.futuresNight?.quote : intraday?.futuresQuote;
  const contractLabel = activeQuote === undefined ? "" : formatContractMonthLabel(activeQuote.contractMonth);
  const coverageText =
    period !== "today" && periodCard?.futures?.status === "ok"
      ? formatLedgerCoverage(periodCard.futures.value.coverageDays, period)
      : null;

  return (
    <FlowPanelShell
      title="코스피200 선물 누적 순매수"
      source={period === "today" ? intraday?.context.source : periodCard?.context.source}
      badges={
        period === "today" ? (
          <>
            {contractLabel !== "" && <span className="mk-futures-tag">{contractLabel}</span>}
            <FuturesStatusTag status={viewedSession === "night" ? nightStatus : dayStatus} />
            {viewedSession === "day" && <SnapshotBadge day={snapshotDay} />}
          </>
        ) : coverageText !== null ? (
          <span className="mk-futures-tag mk-num" data-testid="futures-coverage">원장 {coverageText}</span>
        ) : undefined
      }
      scopeKey={`futures|${period}|${viewedSession}`}
      hoverPrefix="선물"
      on={on}
      controls={
        <>
          {period === "today" && (
            <Segmented
              label="세션"
              mode="pressed"
              size="sm"
              value={viewedSession}
              options={FUTURES_SESSION_OPTIONS}
              onChange={(next) => selection.selectFuturesSession(next, autoSession.anchor)}
            />
          )}
          <Segmented
            label="기간"
            mode="pressed"
            size="sm"
            className="mk-flow-period"
            value={period}
            options={FUTURES_PERIOD_OPTIONS}
            onChange={selection.selectFuturesPeriod}
          />
        </>
      }
    >
      {(hovering) =>
        period === "today" ? (
          viewedSession === "night" ? (
            <FuturesNightFlow enabled={enabled} {...hovering} />
          ) : (
            <FuturesTodayFlow enabled={enabled} {...hovering} />
          )
        ) : (
          <FuturesPeriodFlow period={period} enabled={enabled} {...hovering} />
        )
      }
    </FlowPanelShell>
  );
}

export function FlowChartPanel({
  selection,
  period,
  unit,
  picker,
  enabled,
}: {
  selection: TopSelectionControls;
  period: FlowPeriod;
  unit: FlowUnit;
  picker: FlowPicker;
  enabled: boolean;
}) {
  if (selection.target === "futures") {
    return <FuturesFlowChartPanel selection={selection} enabled={enabled} />;
  }
  return <SpotFlowChartPanel selection={selection} period={period} unit={unit} picker={picker} enabled={enabled} />;
}
