import { type ReactNode, type Ref, type RefObject, useMemo, useRef } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewIndex } from "../../api/generated/MarketOverviewIndex";
import { ApiRequestError } from "../../api/http";
import { INDEX_BAR_LIMIT, useMarketFlow, useMarketIndex, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { Skeleton } from "../overlay/State";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented } from "../ui/Segmented";
import { CardError, FeedMark, FeedUnavailable, SnapshotBadge } from "./CardPart";
import { FlowPlotPane, LevelPlotPane, LineSwatch, PlotXAxis, useFlowPlotLayout, type FlowPlotLayout, type LevelBase } from "./FlowPlot";
import { FuturesStatusTag, useViewedFuturesSession } from "./FuturesStatusTag";
import { formatOptionalCount } from "./breadth";
import {
  BASE_LINES,
  contractsAt,
  futuresIntradayChart,
  futuresNightChart,
  futuresPeriodChart,
  intradayChart,
  lastValue,
  levelAt,
  LINE_LABEL,
  periodChart,
  presentKeys,
  resolveSyncedHover,
  valueAt,
  type AxisMark,
  type FlowChart,
  type LineKey,
  type MarketColumnId,
  type MarketHover,
} from "./cumulativeLines";
import { formatSnapshotDayLabel, MARKET_LABEL } from "./derivedFormat";
import { indexDaysOf, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import {
  formatContractMonthLabel,
  formatLedgerCoverage,
  formatSignedContractCount,
  FUTURES_SESSION_OPTIONS,
  latestFuturesFlow,
  sumFuturesPeriodFlow,
} from "./futuresModel";
import { barsOf } from "./indexBars";
import { formatCount, formatEok, formatLevel, pointChangeOf, signedEok, signedPoints, signedRate, toneOf } from "./marketFormat";
import { shownToggleLines, type TopSelection, type TopSelectionControls } from "./topSelection";

const MISSING = "—";
const BLANK = "\u00a0";

export interface CardLivePrice {
  readonly price: number;
  readonly change: number;
  readonly changeRate: number;
  readonly basePrice: number;
}

export interface CardPriceView {
  readonly priceText: string;
  readonly changeText: string;
  readonly tone: ReturnType<typeof toneOf>;
}

export function resolveCardPriceView({
  live,
  isToday,
  hovered,
  hoveredLevel,
}: {
  live: CardLivePrice | null;
  isToday: boolean;
  hovered: boolean;
  hoveredLevel: number | null;
}): CardPriceView {
  const idle: CardPriceView =
    live === null
      ? { priceText: MISSING, changeText: MISSING, tone: "flat" }
      : {
          priceText: formatLevel(live.price),
          changeText: `${signedPoints(live.change)} (${signedRate(live.changeRate)})`,
          tone: toneOf(live.change),
        };
  if (!hovered) return idle;
  if (!isToday) {
    return {
      priceText: hoveredLevel === null ? MISSING : formatLevel(hoveredLevel),
      changeText: BLANK,
      tone: "flat",
    };
  }
  if (hoveredLevel === null) return idle;
  if (live === null) {
    return { priceText: formatLevel(hoveredLevel), changeText: BLANK, tone: "flat" };
  }
  const diff = hoveredLevel - live.basePrice;
  const rate = live.basePrice === 0 ? 0 : (diff / live.basePrice) * 100;
  return {
    priceText: formatLevel(hoveredLevel),
    changeText: `${signedPoints(diff)} (${signedRate(rate)})`,
    tone: toneOf(diff),
  };
}

const spotLivePriceOf = (index: MarketOverviewIndex): CardLivePrice => {
  const change = pointChangeOf(index.level, index.changeRate);
  return {
    price: index.level,
    change,
    changeRate: index.changeRate,
    basePrice: index.level - change,
  };
};

function toMarketHover(chart: FlowChart, stop: AxisMark | null, source: MarketColumnId, isNight: boolean): MarketHover | null {
  if (stop === null) return null;
  if (chart.xAxis.kind === "intraday") {
    return { kind: "time", at: stop.at, source, night: isNight };
  }
  return stop.date === undefined ? null : { kind: "date", date: stop.date, source };
}

function queryErrorView(error: unknown, label: string, retry: () => void): ReactNode {
  const code = error instanceof ApiRequestError ? error.code : undefined;
  const message = error instanceof Error ? error.message : `${label}을 받지 못했습니다`;
  return <CardError message={message} code={code} retry={retry} />;
}

function FootStat({
  id,
  label,
  value,
  tone,
}: {
  id: string;
  label: string;
  value: ReactNode;
  tone?: ReturnType<typeof toneOf>;
}) {
  return (
    <div data-stat={id}>
      <small>{label}</small>
      <b data-tone={tone}>{value}</b>
    </div>
  );
}

function LegendRow({
  chart,
  hoveredStop,
  institutionLabel,
  suppressed,
}: {
  chart: FlowChart | null;
  hoveredStop: AxisMark | null;
  institutionLabel: string;
  suppressed?: boolean;
}) {
  return (
    <div className="mk-mcol-legend" role="list" aria-label="누적선 범례">
      {BASE_LINES.map((key) => {
        const value =
          suppressed || chart === null
            ? null
            : hoveredStop === null
              ? lastValue(chart, key)
              : valueAt(chart, key, hoveredStop.at);
        const label = key === "institution" ? institutionLabel : LINE_LABEL[key];
        return (
          <div key={key} role="listitem" data-line={key}>
            <small>
              <LineSwatch line={key} />
              {label}
            </small>
            <b data-tone={value === null ? undefined : toneOf(value)}>
              {value === null ? MISSING : signedEok(Math.round(value))}
            </b>
          </div>
        );
      })}
    </div>
  );
}

function MarketCardFrame({
  col,
  ariaLabel,
  headRef,
  title,
  headRight,
  priceView,
  priceTestId,
  changeTestId,
  atText,
  levelRef,
  levelBody,
  flowRef,
  flowBody,
  layout,
  chart,
  hoveredStop,
  institutionLabel,
  suppressedLegend,
  extraLines,
  foot,
}: {
  col: MarketColumnId;
  ariaLabel: string;
  headRef?: Ref<HTMLElement>;
  title: ReactNode;
  headRight?: ReactNode;
  priceView: CardPriceView;
  priceTestId: string;
  changeTestId: string;
  atText: string;
  levelRef: RefObject<HTMLDivElement | null>;
  levelBody: ReactNode;
  flowRef: RefObject<HTMLDivElement | null>;
  flowBody: ReactNode;
  layout: FlowPlotLayout | null;
  chart: FlowChart | null;
  hoveredStop: AxisMark | null;
  institutionLabel: string;
  suppressedLegend?: boolean;
  extraLines?: ReactNode;
  foot: ReactNode;
}) {
  return (
    <article className="mk-mcol" data-market-col={col} aria-label={ariaLabel}>
      <header className="mk-mcol-head" ref={headRef}>
        <div className="mk-mcol-name">{title}</div>
        <div className="mk-mcol-right">{headRight}</div>
        <div className="mk-mcol-price mk-num">
          <b data-tone={priceView.tone} data-testid={priceTestId}>{priceView.priceText}</b>
          <span data-tone={priceView.tone} data-testid={changeTestId}>{priceView.changeText}</span>
        </div>
        <div className="mk-mcol-at mk-num" data-testid="card-hover-at">{atText}</div>
      </header>

      <div ref={levelRef} className="mk-mcol-plot" data-kind="level">{levelBody}</div>
      <div ref={flowRef} className="mk-mcol-plot" data-kind="flow">{flowBody}</div>

      <div className="mk-mcol-xaxis">
        {layout !== null && <PlotXAxis projection={layout.projection} />}
      </div>

      <div className="mk-mcol-box mk-num">
        <LegendRow chart={chart} hoveredStop={hoveredStop} institutionLabel={institutionLabel} suppressed={suppressedLegend} />
        <div className="mk-mcol-extra" data-testid="card-extra-lines">{extraLines}</div>
        <div className="mk-mcol-foot" data-testid="card-status">{foot}</div>
      </div>
    </article>
  );
}

function intradaySpotLabel(market: Market, snapshotDay: KstDate | undefined): string {
  return snapshotDay === undefined ? `${MARKET_LABEL[market]} 오늘` : `${MARKET_LABEL[market]} ${formatSnapshotDayLabel(snapshotDay)}`;
}

function intradayFuturesLabel(snapshotDay: KstDate | undefined): string {
  return snapshotDay === undefined ? "코스피200 선물 오늘" : `코스피200 선물 ${formatSnapshotDayLabel(snapshotDay)}`;
}

export function SpotMarketCard({
  market,
  selection,
  period,
  unit,
  hover,
  onHover,
  headRef,
  enabled,
}: {
  market: Market;
  selection: TopSelection;
  period: FlowPeriod;
  unit: FlowUnit;
  hover: MarketHover | null;
  onHover: (next: MarketHover | null) => void;
  headRef?: Ref<HTMLElement>;
  enabled: boolean;
}) {
  const isToday = period === "today";
  const indexOn = useOverviewOn("index");
  const intradayOn = useOverviewOn("intradayFlow");
  const periodOn = useOverviewOn("flow");
  const flowOn = isToday ? intradayOn : periodOn;

  const indexQuery = useMarketIndex(market, { enabled: enabled && indexOn });
  const intradayQuery = useMarketIntraday(market, { enabled: enabled && intradayOn && isToday });
  const periodQuery = useMarketFlow(market, isToday ? "20" : period, { enabled: enabled && periodOn && !isToday });
  const minuteBars = useMarketIndexBars(market, "1m", { enabled: enabled && indexOn && isToday });
  const dailyBars = useMarketIndexBars(
    market,
    "D",
    { enabled: enabled && indexOn && !isToday },
    isToday ? INDEX_BAR_LIMIT.D : indexDaysOf(period, INDEX_BAR_LIMIT.D),
  );

  const indexPart = indexQuery.data?.index;
  const index = indexPart?.status === "ok" ? indexPart.value : null;
  const breadth = index?.breadth ?? null;
  const livePrice = useMemo(() => (index === null ? null : spotLivePriceOf(index)), [index]);
  const levelBase = useMemo<LevelBase | undefined>(
    () => (isToday && livePrice !== null ? { close: livePrice.basePrice, tone: toneOf(livePrice.change) } : undefined),
    [isToday, livePrice],
  );

  const intradayData = isToday && intradayQuery.data?.context.market === market ? intradayQuery.data : undefined;
  const periodCard =
    !isToday && periodQuery.data?.period === period && periodQuery.data.context.market === market
      ? periodQuery.data
      : undefined;
  const activeBars = isToday ? minuteBars : dailyBars;
  const levelsFailed = activeBars.isError && activeBars.data === undefined;

  const chart = useMemo<FlowChart | null>(() => {
    if (!flowOn) return null;
    if (isToday) {
      return intradayData === undefined ? null : intradayChart(intradayData.day, intradayData.points, barsOf(minuteBars.data));
    }
    if (periodCard === undefined || periodCard.investors.status !== "ok") return null;
    return periodChart(
      periodCard.investors.value,
      barsOf(dailyBars.data),
      unit,
      periodCard.program.status === "ok" ? periodCard.program.value : null,
    );
  }, [flowOn, isToday, intradayData, minuteBars.data, periodCard, dailyBars.data, unit]);

  const toggled = useMemo(() => shownToggleLines(selection), [selection]);
  const shown = useMemo<readonly LineKey[]>(() => {
    if (chart === null) return [];
    const wanted = new Set<LineKey>([...BASE_LINES, ...toggled]);
    return presentKeys(chart).filter((key) => wanted.has(key));
  }, [chart, toggled]);

  const levelRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const layout = useFlowPlotLayout({ chart, shown, levelBase, flowRef, levelRef });
  const hoveredStop = useMemo(() => (chart === null ? null : resolveSyncedHover(chart, hover, false)), [chart, hover]);
  const handlePointerHover = (stop: AxisMark | null) => {
    if (chart === null) return;
    onHover(toMarketHover(chart, stop, market, false));
  };

  const hoveredLevel = chart === null || hoveredStop === null ? null : levelAt(chart, hoveredStop.at);
  const priceView = resolveCardPriceView({
    live: livePrice,
    isToday,
    hovered: hoveredStop !== null,
    hoveredLevel,
  });

  const atText = isToday ? (hoveredStop?.label ?? "") : (hoveredStop?.label ?? `최근 ${PERIOD_LABEL[period]}`);
  const chartLabel = isToday
    ? intradaySpotLabel(market, intradayData?.snapshotDay)
    : `${MARKET_LABEL[market]} 최근 ${PERIOD_LABEL[period]}`;
  const source = isToday ? intradayData?.context.source : periodCard?.context.source;

  const isFlowLoading =
    flowOn &&
    (isToday
      ? intradayData === undefined && !intradayQuery.isError
      : periodCard === undefined && !periodQuery.isError);
  const flowError =
    flowOn && isToday && intradayData === undefined && intradayQuery.isError
      ? queryErrorView(intradayQuery.error, "장중 누적선", () => void intradayQuery.refetch())
      : flowOn && !isToday && periodCard === undefined && periodQuery.isError
        ? queryErrorView(periodQuery.error, "기간 누적선", () => void periodQuery.refetch())
        : flowOn && !isToday && periodCard !== undefined && periodCard.investors.status === "failed"
          ? <CardError message={periodCard.investors.error.message} code={periodCard.investors.error.code} retry={() => void periodQuery.refetch()} />
          : null;

  const emptyNote = isToday
    ? intradayData?.context.phase === "preMarket"
      ? "투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다"
      : "오늘 쌓인 장중 표본이 없습니다"
    : "이 기간의 수급 자료가 없습니다";

  const program = useMemo<number | null>(() => {
    if (isToday) {
      if (intradayData === undefined) return null;
      let latestAt = -Infinity;
      let latest: number | null = null;
      for (const point of intradayData.points) {
        if (point.programEok !== null && point.at >= latestAt) {
          latestAt = point.at;
          latest = Number(point.programEok);
        }
      }
      return latest;
    }
    if (periodCard?.program.status !== "ok" || periodCard.program.value.length === 0) return null;
    return periodCard.program.value.reduce((total, day) => total + day.totalEok, 0);
  }, [isToday, intradayData, periodCard]);

  return (
    <MarketCardFrame
      col={market}
      ariaLabel={MARKET_LABEL[market]}
      headRef={headRef}
      title={
        <>
          <span>{MARKET_LABEL[market]}</span>
          {index?.basis === "nxtPreMarket" && <span className="mk-premarket-tag">NXT 장전</span>}
          {isToday && <SnapshotBadge day={intradayData?.snapshotDay} />}
          <FeedMark received={source} />
        </>
      }
      priceView={priceView}
      priceTestId="index-level"
      changeTestId="index-change"
      atText={atText}
      levelRef={levelRef}
      levelBody={
        isFlowLoading ? (
          <Skeleton label={`${MARKET_LABEL[market]} 지수 선을 받는 중`} shape="chart" minHeight="var(--mk-flow-level)" />
        ) : levelsFailed ? (
          <div className="mk-lines-empty-flow">지수 선을 받지 못했습니다</div>
        ) : chart !== null && layout !== null && chart.levels.length > 0 ? (
          <LevelPlotPane
            chart={chart}
            layout={layout}
            label={chartLabel}
            levelBase={levelBase}
            hoveredStop={hoveredStop}
            onPointerHover={handlePointerHover}
          />
        ) : (
          <div className="mk-lines-empty-flow" />
        )
      }
      flowRef={flowRef}
      flowBody={
        !flowOn ? (
          <div className="mk-mcol-unavailable"><FeedUnavailable /></div>
        ) : isFlowLoading ? (
          <Skeleton label={`${MARKET_LABEL[market]} 누적선을 받는 중`} shape="chart" minHeight="var(--mk-flow-main)" />
        ) : flowError !== null ? (
          <div className="mk-mcol-unavailable">{flowError}</div>
        ) : chart !== null && layout !== null ? (
          <FlowPlotPane
            chart={chart}
            layout={layout}
            label={chartLabel}
            hoveredStop={hoveredStop}
            onPointerHover={handlePointerHover}
          />
        ) : (
          <div className="mk-lines-empty-flow">{emptyNote}</div>
        )
      }
      layout={layout}
      chart={chart}
      hoveredStop={hoveredStop}
      institutionLabel="기관계"
      extraLines={toggled.map((line) => {
        const value =
          chart === null ? null : hoveredStop === null ? lastValue(chart, line) : valueAt(chart, line, hoveredStop.at);
        return (
          <span key={line} data-line={line}>
            <LineSwatch line={line} />
            {LINE_LABEL[line]}{" "}
            <b data-tone={value === null ? undefined : toneOf(value)}>
              {value === null ? MISSING : signedEok(Math.round(value))}
            </b>
          </span>
        );
      })}
      foot={
        <>
          <FootStat id="rising" label="상승" value={formatOptionalCount(breadth?.rising ?? null)} tone="up" />
          <FootStat id="flat" label="보합" value={formatOptionalCount(breadth?.flat ?? null)} />
          <FootStat id="falling" label="하락" value={formatOptionalCount(breadth?.falling ?? null)} tone="down" />
          <FootStat id="tradeValue" label="거래대금" value={index === null ? MISSING : formatEok(index.tradeValueEok)} />
          <FootStat
            id="program"
            label="프로그램"
            value={program === null ? MISSING : signedEok(Math.round(program))}
            tone={program === null ? undefined : toneOf(program)}
          />
          <div data-stat="limits">
            <small>상한가 · 하한가</small>
            <b>
              <span data-stat="upperLimit" data-tone="up">{formatOptionalCount(breadth?.upperLimit ?? null)}</span>
              {" · "}
              <span data-stat="lowerLimit" data-tone="down">{formatOptionalCount(breadth?.lowerLimit ?? null)}</span>
            </b>
          </div>
        </>
      }
    />
  );
}

export function FuturesMarketCard({
  selection,
  period,
  unit,
  hover,
  onHover,
  enabled,
}: {
  selection: TopSelectionControls;
  period: FlowPeriod;
  unit: FlowUnit;
  hover: MarketHover | null;
  onHover: (next: MarketHover | null) => void;
  enabled: boolean;
}) {
  const isToday = period === "today";
  const indexOn = useOverviewOn("index");
  const periodOn = useOverviewOn("flow");
  const kospiIndex = useMarketIndex("kospi", { enabled: enabled && indexOn }).data?.index;
  const volatility = kospiIndex?.status === "ok" ? kospiIndex.value.volatility : null;

  const { intraday, intradayOn, dayStatus, nightStatus, autoSession, viewedSession, isNightView, waitingForNight, snapshotDay } =
    useViewedFuturesSession(selection, enabled, enabled && isToday);
  const isNightToday = isToday && isNightView;
  const flowOn = isToday ? intradayOn : periodOn;

  const intradayQuery = useMarketIntraday("kospi", { enabled: enabled && intradayOn });
  const periodQuery = useMarketFlow("kospi", isToday ? "20" : period, { enabled: enabled && periodOn && !isToday });
  const periodCard = !isToday && periodQuery.data?.period === period ? periodQuery.data : undefined;

  const activeQuote = isNightToday ? intraday?.futuresNight?.quote : intraday?.futuresQuote;
  const contractLabel = activeQuote === undefined ? "" : formatContractMonthLabel(activeQuote.contractMonth);
  const coverageText =
    !isToday && periodCard?.futures?.status === "ok"
      ? formatLedgerCoverage(periodCard.futures.value.coverageDays, period)
      : null;

  const chart = useMemo<FlowChart | null>(() => {
    if (!flowOn) return null;
    if (isToday) {
      if (isNightView) {
        return intraday?.futuresNight === undefined ? null : futuresNightChart(intraday.futuresNight);
      }
      return intraday === undefined ? null : futuresIntradayChart(intraday.day, intraday.points);
    }
    if (periodCard?.futures?.status !== "ok") return null;
    const referenceDates =
      periodCard.investors.status === "ok" ? periodCard.investors.value.map((day) => day.date) : undefined;
    return futuresPeriodChart(periodCard.futures.value.days, referenceDates, unit);
  }, [flowOn, isToday, isNightView, intraday, periodCard, unit]);

  const shown = useMemo<readonly LineKey[]>(() => {
    if (chart === null || isNightToday) return [];
    return BASE_LINES.filter((key) => chart.series[key].length > 0);
  }, [chart, isNightToday]);

  const livePrice = useMemo<CardLivePrice | null>(
    () =>
      activeQuote === undefined
        ? null
        : {
            price: activeQuote.price,
            change: activeQuote.change,
            changeRate: activeQuote.changeRate,
            basePrice: activeQuote.basePrice,
          },
    [activeQuote],
  );
  const levelBase = useMemo<LevelBase | undefined>(
    () => (isToday && livePrice !== null ? { close: livePrice.basePrice, tone: toneOf(livePrice.change) } : undefined),
    [isToday, livePrice],
  );

  const levelRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const layout = useFlowPlotLayout({ chart, shown, levelBase, flowRef, levelRef, hasEmptyFlow: isNightToday });
  const hoveredStop = useMemo(
    () => (chart === null ? null : resolveSyncedHover(chart, hover, isNightToday)),
    [chart, hover, isNightToday],
  );
  const handlePointerHover = (stop: AxisMark | null) => {
    if (chart === null) return;
    onHover(toMarketHover(chart, stop, "futures", isNightToday));
  };

  const hoveredLevel = chart === null || hoveredStop === null ? null : levelAt(chart, hoveredStop.at);
  const priceView = resolveCardPriceView({
    live: livePrice,
    isToday,
    hovered: hoveredStop !== null,
    hoveredLevel: isToday ? hoveredLevel : null,
  });

  const atText = isToday ? (hoveredStop?.label ?? "") : (hoveredStop?.label ?? `최근 ${PERIOD_LABEL[period]}`);
  const chartLabel = isToday
    ? isNightView
      ? "코스피200 선물 야간"
      : intradayFuturesLabel(snapshotDay)
    : `코스피200 선물 최근 ${PERIOD_LABEL[period]}`;
  const source = isToday ? intraday?.context.source : periodCard?.context.source;

  const isFlowLoading =
    flowOn &&
    (isToday
      ? intraday === undefined && !intradayQuery.isError
      : periodCard === undefined && !periodQuery.isError);
  const flowError =
    flowOn && isToday && intraday === undefined && intradayQuery.isError
      ? queryErrorView(intradayQuery.error, "선물 장중 누적선", () => void intradayQuery.refetch())
      : flowOn && !isToday && periodCard === undefined && periodQuery.isError
        ? queryErrorView(periodQuery.error, "선물 기간 누적선", () => void periodQuery.refetch())
        : flowOn && !isToday && periodCard?.futures?.status === "failed"
          ? <CardError message={periodCard.futures.error.message} code={periodCard.futures.error.code} retry={() => void periodQuery.refetch()} />
          : null;

  const flowEmptyText = isToday
    ? isNightView
      ? "야간에는 투자자별 수급이 없습니다"
      : intraday?.context.phase === "preMarket"
        ? "코스피200 선물 주간 시세·수급은 08:45 개시 후 집계합니다"
        : "오늘 쌓인 선물 장중 표본이 없습니다"
    : periodCard?.futures?.status === "ok"
      ? `원장 ${formatLedgerCoverage(periodCard.futures.value.coverageDays, period)} · 쌓인 일별 선물 수급이 없습니다`
      : "선물 기간 수급 자료가 없습니다";

  const snapshot = isNightToday
    ? null
    : isToday
      ? latestFuturesFlow(intraday?.points ?? [])
      : periodCard?.futures?.status === "ok"
        ? sumFuturesPeriodFlow(periodCard.futures.value.days)
        : null;

  const foreignContracts =
    isNightToday
      ? null
      : hoveredStop !== null && chart !== null
        ? contractsAt(chart, "foreign", hoveredStop.at)
        : (snapshot?.foreignContracts ?? null);
  const institutionContracts =
    isNightToday
      ? null
      : hoveredStop !== null && chart !== null
        ? contractsAt(chart, "institution", hoveredStop.at)
        : (snapshot?.institutionContracts ?? null);

  return (
    <MarketCardFrame
      col="futures"
      ariaLabel="코스피200 선물"
      title={
        <>
          <span>코스피200 선물</span>
          {isToday ? (
            <>
              {contractLabel !== "" && (
                <span className="mk-futures-tag" data-testid="futures-contract">{contractLabel}</span>
              )}
              <FuturesStatusTag status={isNightView ? nightStatus : dayStatus} />
              {!isNightView && waitingForNight && (
                <span className="mk-futures-tag" data-night-waiting="true">야간 대기</span>
              )}
              {!isNightView && <SnapshotBadge day={snapshotDay} />}
            </>
          ) : (
            coverageText !== null && (
              <span className="mk-futures-tag mk-num" data-testid="futures-coverage">원장 {coverageText}</span>
            )
          )}
          <FeedMark received={source} />
        </>
      }
      headRight={
        isToday && (
          <Segmented
            label="세션"
            mode="pressed"
            size="xs"
            className="mk-futures-session"
            value={viewedSession}
            options={FUTURES_SESSION_OPTIONS}
            onChange={(next) => selection.selectFuturesSession(next, autoSession.anchor)}
          />
        )
      }
      priceView={priceView}
      priceTestId="futures-price"
      changeTestId="futures-change"
      atText={atText}
      levelRef={levelRef}
      levelBody={
        isFlowLoading ? (
          <Skeleton label="선물 가격 선을 받는 중" shape="chart" minHeight="var(--mk-flow-level)" />
        ) : !isToday ? (
          <div className="mk-lines-empty-flow">선물 가격 선은 ‘오늘’에만 있습니다</div>
        ) : chart !== null && layout !== null && chart.levels.length > 0 ? (
          <LevelPlotPane
            chart={chart}
            layout={layout}
            label={chartLabel}
            levelLabel={isNightView ? "야간 선물 가격" : "선물 가격"}
            levelDecimals={2}
            levelBase={levelBase}
            hoveredStop={hoveredStop}
            onPointerHover={handlePointerHover}
          />
        ) : isNightView && flowOn && flowError === null ? (
          <div className="mk-lines-empty-flow">쌓인 야간 선물 시세가 없습니다</div>
        ) : (
          <div className="mk-lines-empty-flow" />
        )
      }
      flowRef={flowRef}
      flowBody={
        !flowOn ? (
          <div className="mk-mcol-unavailable"><FeedUnavailable /></div>
        ) : isFlowLoading ? (
          <Skeleton label="선물 누적선을 받는 중" shape="chart" minHeight="var(--mk-flow-main)" />
        ) : flowError !== null ? (
          <div className="mk-mcol-unavailable">{flowError}</div>
        ) : isNightToday ? (
          <div className="mk-lines-empty-flow" data-testid="futures-night-no-flow">
            야간에는 투자자별 수급이 없습니다
          </div>
        ) : chart !== null && layout !== null && shown.length > 0 ? (
          <FlowPlotPane
            chart={chart}
            layout={layout}
            label={chartLabel}
            hoveredStop={hoveredStop}
            onPointerHover={handlePointerHover}
          />
        ) : (
          <div className="mk-lines-empty-flow">{flowEmptyText}</div>
        )
      }
      layout={layout}
      chart={chart}
      hoveredStop={hoveredStop}
      institutionLabel="기관"
      suppressedLegend={isNightToday}
      foot={
        <>
          <FootStat
            id="basis"
            label="베이시스"
            value={isNightToday || activeQuote?.basis === undefined ? MISSING : signedPoints(activeQuote.basis)}
            tone={isNightToday || activeQuote?.basis === undefined ? undefined : toneOf(activeQuote.basis)}
          />
          <FootStat
            id="openInterest"
            label="미결제약정"
            value={activeQuote?.openInterest === undefined ? MISSING : formatCount(activeQuote.openInterest)}
          />
          <FootStat
            id="volume"
            label="거래량"
            value={activeQuote?.volume === undefined ? MISSING : formatCount(activeQuote.volume)}
          />
          <FootStat
            id="vkospi"
            label="VKOSPI"
            value={
              volatility === null || volatility === undefined ? (
                MISSING
              ) : (
                <>
                  {formatLevel(volatility.level)}{" "}
                  <span className="mk-mcol-sub" data-tone={toneOf(volatility.changeRate)}>
                    {signedRate(volatility.changeRate)}
                  </span>
                </>
              )
            }
          />
          <FootStat
            id="futuresForeignContracts"
            label="외국인 계약"
            value={foreignContracts === null ? MISSING : formatSignedContractCount(foreignContracts)}
            tone={foreignContracts === null ? undefined : toneOf(foreignContracts)}
          />
          <FootStat
            id="futuresInstitutionContracts"
            label="기관 계약"
            value={institutionContracts === null ? MISSING : formatSignedContractCount(institutionContracts)}
            tone={institutionContracts === null ? undefined : toneOf(institutionContracts)}
          />
        </>
      }
    />
  );
}
