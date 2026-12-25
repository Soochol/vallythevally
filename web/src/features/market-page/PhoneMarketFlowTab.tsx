import { useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { ApiRequestError } from "../../api/http";
import {
  INDEX_BAR_LIMIT,
  useMarketFlow,
  useMarketIndex,
  useMarketIndexBars,
  useMarketIntraday,
} from "../../session/marketOverview";
import { ChevronIcon } from "../../ui/icons";
import { Skeleton } from "../overlay/State";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { formatOptionalCount } from "./breadth";
import { CardError, FeedUnavailable, SnapshotBadge } from "./CardPart";
import {
  BASE_LINES,
  contractsAt,
  futuresIntradayChart,
  futuresNightChart,
  futuresPeriodChart,
  intradayChart,
  lastValue,
  LINE_LABEL,
  periodChart,
  presentKeys,
  TOGGLE_LINES,
  valueAt,
  type AxisMark,
  type FlowChart,
  type LineKey,
  type MarketColumnId,
  type ToggleLine,
} from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import {
  defaultUnitOf,
  FLOW_UNIT_LABEL,
  indexDaysOf,
  PERIOD_LABEL,
  receivedPeriodLabel,
  type FlowPeriod,
  type FlowUnit,
} from "./flowPeriod";
import {
  FlowPlotPane,
  LevelPlotPane,
  LineSwatch,
  PlotXAxis,
  useFlowPlotLayout,
  type LevelBase,
} from "./FlowPlot";
import {
  formatContractMonthLabel,
  formatLedgerCoverage,
  formatSignedContractCount,
  FUTURES_SESSION_OPTIONS,
  latestFuturesFlow,
  sumFuturesPeriodFlow,
} from "./futuresModel";
import { FuturesStatusTag, useViewedFuturesSession } from "./FuturesStatusTag";
import { barsOf } from "./indexBars";
import { formatCount, formatEok, formatLevel, pointChangeOf, signedEok, signedPoints, signedRate, toneOf } from "./marketFormat";
import { PhoneLeadersBlock, PhoneTurnoverCreditBlock } from "./PhoneMarketLeadersTurnover";
import { shownToggleLines, type TopSelectionControls } from "./topSelection";
import { useFlowFigures } from "./useFlowFigures";
import { object } from "../../lib/josa";

const MISSING = "—";
const SPARK_W = 68;
const SPARK_H = 22;
const SPARK_PAD = 2;

const FLOW_MARKET_OPTIONS: readonly SegmentedOption<MarketColumnId>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
  { value: "futures", label: "선물" },
];

function MiniSparkline({
  values,
  base,
  tone,
}: {
  readonly values: readonly number[];
  readonly base: number | null;
  readonly tone: ReturnType<typeof toneOf>;
}) {
  if (values.length < 2) {
    return (
      <svg className="phone-mk-spark-svg" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true">
        <line className="phone-mk-spark-base" x1={0} x2={SPARK_W} y1={SPARK_H / 2} y2={SPARK_H / 2} />
      </svg>
    );
  }
  const reference = base ?? values[0]!;
  let min = reference;
  let max = reference;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min || 1;
  const innerH = SPARK_H - SPARK_PAD * 2;
  const yOf = (value: number) => SPARK_PAD + ((max - value) / span) * innerH;
  const points = values
    .map((value, index) => `${((index / (values.length - 1)) * SPARK_W).toFixed(1)},${yOf(value).toFixed(1)}`)
    .join(" ");
  const baseY = yOf(reference);
  return (
    <svg className="phone-mk-spark-svg" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true">
      <line className="phone-mk-spark-base" x1={0} x2={SPARK_W} y1={baseY} y2={baseY} />
      <polyline className="phone-mk-spark-line" data-tone={tone} points={points} />
    </svg>
  );
}

function queryErrorView(error: unknown, label: string, retry: () => void) {
  const code = error instanceof ApiRequestError ? error.code : undefined;
  const message = error instanceof Error ? error.message : `${object(label)} 받지 못했습니다`;
  return <CardError message={message} code={code} retry={retry} />;
}

function PhoneIndexStrip({
  flowMarket,
  period,
  selection,
  onSelectMarket,
  enabled,
}: {
  readonly flowMarket: MarketColumnId;
  readonly period: FlowPeriod;
  readonly selection: TopSelectionControls;
  readonly onSelectMarket: (next: MarketColumnId) => void;
  readonly enabled: boolean;
}) {
  const isToday = period === "today";
  const indexOn = useOverviewOn("index");
  const kospiQuery = useMarketIndex("kospi", { enabled: enabled && indexOn });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: enabled && indexOn });
  const kospiBars = useMarketIndexBars("kospi", isToday ? "1m" : "D", { enabled: enabled && indexOn }, isToday ? INDEX_BAR_LIMIT["1m"] : indexDaysOf(period, INDEX_BAR_LIMIT.D));
  const kosdaqBars = useMarketIndexBars("kosdaq", isToday ? "1m" : "D", { enabled: enabled && indexOn }, isToday ? INDEX_BAR_LIMIT["1m"] : indexDaysOf(period, INDEX_BAR_LIMIT.D));
  const futures = useViewedFuturesSession(selection, enabled, enabled && isToday);

  const kospi = kospiQuery.data?.index.status === "ok" ? kospiQuery.data.index.value : null;
  const kosdaq = kosdaqQuery.data?.index.status === "ok" ? kosdaqQuery.data.index.value : null;
  const futuresQuote = futures.isNightView && isToday ? futures.intraday?.futuresNight?.quote : futures.intraday?.futuresQuote;
  const vkospi = kospi?.volatility ?? null;

  const kospiValues = useMemo(() => barsOf(kospiBars.data).map((bar) => bar.c), [kospiBars.data]);
  const kosdaqValues = useMemo(() => barsOf(kosdaqBars.data).map((bar) => bar.c), [kosdaqBars.data]);
  const futuresValues = useMemo(() => {
    if (futures.isNightView && isToday) {
      return (futures.intraday?.futuresNight?.points ?? []).map((point) => point.price);
    }
    return (futures.intraday?.points ?? [])
      .map((point) => point.futuresPrice)
      .filter((price): price is number => price !== undefined);
  }, [futures.isNightView, futures.intraday, isToday]);

  const kospiBase = kospi === null ? null : kospi.level - pointChangeOf(kospi.level, kospi.changeRate);
  const kosdaqBase = kosdaq === null ? null : kosdaq.level - pointChangeOf(kosdaq.level, kosdaq.changeRate);

  return (
    <ul className="phone-mk-index-strip" aria-label="주요 지수" data-testid="phone-market-index-strip">
      <li>
        <button
          type="button"
          className="phone-mk-index-row"
          aria-pressed={flowMarket === "kospi"}
          onClick={() => onSelectMarket("kospi")}
        >
          <span className="phone-mk-index-name">코스피</span>
          <MiniSparkline values={kospiValues} base={kospiBase} tone={kospi === null ? "flat" : toneOf(kospi.changeRate)} />
          <span className="phone-mk-index-val">{kospi === null ? MISSING : formatLevel(kospi.level)}</span>
          <span className="phone-mk-index-rate" data-tone={kospi === null ? "flat" : toneOf(kospi.changeRate)}>
            {kospi === null ? MISSING : signedRate(kospi.changeRate)}
          </span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className="phone-mk-index-row"
          aria-pressed={flowMarket === "kosdaq"}
          onClick={() => onSelectMarket("kosdaq")}
        >
          <span className="phone-mk-index-name">코스닥</span>
          <MiniSparkline values={kosdaqValues} base={kosdaqBase} tone={kosdaq === null ? "flat" : toneOf(kosdaq.changeRate)} />
          <span className="phone-mk-index-val">{kosdaq === null ? MISSING : formatLevel(kosdaq.level)}</span>
          <span className="phone-mk-index-rate" data-tone={kosdaq === null ? "flat" : toneOf(kosdaq.changeRate)}>
            {kosdaq === null ? MISSING : signedRate(kosdaq.changeRate)}
          </span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className="phone-mk-index-row"
          aria-pressed={flowMarket === "futures"}
          onClick={() => onSelectMarket("futures")}
        >
          <span className="phone-mk-index-name">코스피200 선물</span>
          <MiniSparkline
            values={futuresValues}
            base={futuresQuote?.basePrice ?? null}
            tone={futuresQuote === undefined ? "flat" : toneOf(futuresQuote.changeRate)}
          />
          <span className="phone-mk-index-val">{futuresQuote === undefined ? MISSING : formatLevel(futuresQuote.price)}</span>
          <span className="phone-mk-index-rate" data-tone={futuresQuote === undefined ? "flat" : toneOf(futuresQuote.changeRate)}>
            {futuresQuote === undefined ? MISSING : signedRate(futuresQuote.changeRate)}
          </span>
        </button>
      </li>
      <li className="phone-mk-index-row">
        <span className="phone-mk-index-name">VKOSPI</span>
        <MiniSparkline values={[]} base={null} tone={vkospi === null ? "flat" : toneOf(vkospi.changeRate)} />
        <span className="phone-mk-index-val">{vkospi === null ? MISSING : formatLevel(vkospi.level)}</span>
        <span className="phone-mk-index-rate" data-tone={vkospi === null ? "flat" : toneOf(vkospi.changeRate)}>
          {vkospi === null ? MISSING : signedRate(vkospi.changeRate)}
        </span>
      </li>
    </ul>
  );
}

function PhoneSpotFlowPanel({
  market,
  period,
  unit,
  selection,
  enabled,
}: {
  readonly market: Market;
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly selection: TopSelectionControls;
  readonly enabled: boolean;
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
  const flowSummary = useFlowFigures(market, period, enabled);

  const [hoveredStop, setHoveredStop] = useState<AxisMark | null>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);

  const index = indexQuery.data?.index.status === "ok" ? indexQuery.data.index.value : null;
  const breadth = index?.breadth ?? null;
  const intradayData = isToday && intradayQuery.data?.context.market === market ? intradayQuery.data : undefined;
  const periodCard = !isToday && periodQuery.data?.period === period && periodQuery.data.context.market === market ? periodQuery.data : undefined;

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

  const layout = useFlowPlotLayout({ chart, shown, flowRef, levelRef });
  const activeStop = hoveredStop !== null && chart !== null ? hoveredStop : null;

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

  const chartLabel = isToday ? `${MARKET_LABEL[market]} 오늘` : `${MARKET_LABEL[market]} 최근 ${receivedPeriodLabel(period, flowSummary.receivedDays)}`;

  const visibleSeriesKeys: readonly LineKey[] = [...BASE_LINES, ...toggled];

  return (
    <>
      <div className="phone-mk-panel" data-testid="phone-spot-flow-panel">
        <div className="phone-mk-series-strip" role="list" aria-label="투자자별 누적 순매수">
          {visibleSeriesKeys.map((key) => {
            const val =
              chart === null
                ? null
                : activeStop === null
                  ? lastValue(chart, key)
                  : valueAt(chart, key, activeStop.at);
            return (
              <span key={key} role="listitem" className="phone-mk-series-item" data-line={key}>
                <LineSwatch line={key} />
                <span>{LINE_LABEL[key]}</span>
                <b data-tone={val === null ? "flat" : toneOf(val)}>
                  {val === null ? MISSING : signedEok(Math.round(val))}
                </b>
              </span>
            );
          })}
        </div>

        <div ref={flowRef} className="phone-mk-plot-box" data-kind="flow">
          {!flowOn ? (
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
              hoveredStop={activeStop}
              onPointerHover={setHoveredStop}
            />
          ) : isToday ? (
            <div className="mk-lines-empty-flow" />
          ) : (
            <div className="mk-lines-empty-flow">이 기간의 수급 자료가 없습니다</div>
          )}
        </div>

        <div className="phone-mk-xaxis">
          {layout !== null && <PlotXAxis projection={layout.projection} />}
        </div>

        <div className="phone-mk-stats-grid" aria-label="시장 요약">
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">상승</span>
            <span className="phone-mk-stat-val" data-tone="up">{formatOptionalCount(breadth?.rising ?? null)}</span>
          </div>
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">보합</span>
            <span className="phone-mk-stat-val" data-tone="flat">{formatOptionalCount(breadth?.flat ?? null)}</span>
          </div>
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">하락</span>
            <span className="phone-mk-stat-val" data-tone="down">{formatOptionalCount(breadth?.falling ?? null)}</span>
          </div>
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">거래대금</span>
            <span className="phone-mk-stat-val">{index === null ? MISSING : formatEok(index.tradeValueEok)}</span>
          </div>
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">프로그램</span>
            <span className="phone-mk-stat-val" data-tone={program === null ? "flat" : toneOf(program)}>
              {program === null ? MISSING : signedEok(Math.round(program))}
            </span>
          </div>
          <div className="phone-mk-stat-cell">
            <span className="phone-mk-stat-label">상하한가</span>
            <span className="phone-mk-stat-val">
              <span data-tone="up">{formatOptionalCount(breadth?.upperLimit ?? null)}</span>
              {" · "}
              <span data-tone="down">{formatOptionalCount(breadth?.lowerLimit ?? null)}</span>
            </span>
          </div>
        </div>
      </div>

      <div className="phone-mk-kv-grid" role="group" aria-label="기관 세부 순매수" data-testid="phone-institution-detail">
        {TOGGLE_LINES.map((line: ToggleLine) => {
          const val = flowSummary.figures?.[line] ?? null;
          const on = selection.lines.has(line);
          const interactive = on || val !== null;
          const rounded = val === null ? null : Math.round(val);
          return (
            <button
              key={line}
              type="button"
              className="phone-mk-kv-btn"
              data-line={line}
              aria-pressed={on}
              disabled={!interactive}
              onClick={() => selection.toggleLine(line)}
            >
              <span className="phone-mk-kv-key">
                {on && <LineSwatch line={line} />}
                <span>{LINE_LABEL[line]}</span>
              </span>
              <span className="phone-mk-kv-val" data-tone={rounded === null ? "flat" : toneOf(rounded)}>
                {rounded === null ? MISSING : rounded === 0 ? "0" : signedEok(rounded)}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

function PhoneFuturesFlowPanel({
  period,
  unit,
  selection,
  enabled,
}: {
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly selection: TopSelectionControls;
  readonly enabled: boolean;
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

  const levelBase = useMemo<LevelBase | undefined>(
    () => (isToday && activeQuote !== undefined ? { close: activeQuote.basePrice, tone: toneOf(activeQuote.change) } : undefined),
    [isToday, activeQuote],
  );

  const [hoveredStop, setHoveredStop] = useState<AxisMark | null>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const layout = useFlowPlotLayout({ chart, shown, levelBase, flowRef, levelRef, hasEmptyFlow: isNightToday });
  const activeStop = hoveredStop !== null && chart !== null ? hoveredStop : null;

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

  const snapshot = isNightToday
    ? null
    : isToday
      ? latestFuturesFlow(intraday?.points ?? [])
      : periodCard?.futures?.status === "ok"
        ? sumFuturesPeriodFlow(periodCard.futures.value.days)
        : null;

  const foreignContracts = isNightToday
    ? null
    : activeStop !== null && chart !== null
      ? contractsAt(chart, "foreign", activeStop.at)
      : (snapshot?.foreignContracts ?? null);
  const institutionContracts = isNightToday
    ? null
    : activeStop !== null && chart !== null
      ? contractsAt(chart, "institution", activeStop.at)
      : (snapshot?.institutionContracts ?? null);

  const chartLabel = isToday ? (isNightView ? "코스피200 선물 야간" : "코스피200 선물 오늘") : `코스피200 선물 최근 ${PERIOD_LABEL[period]}`;

  return (
    <div className="phone-mk-panel" data-testid="phone-futures-flow-panel">
      <div className="phone-mk-futures-top">
        <div className="phone-mk-futures-tags">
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
        </div>
        {isToday && (
          <Segmented
            label="세션"
            mode="pressed"
            size="sm"
            variant="plain"
            value={viewedSession}
            options={FUTURES_SESSION_OPTIONS}
            onChange={(next) => selection.selectFuturesSession(next, autoSession.anchor)}
          />
        )}
      </div>

      {activeQuote !== undefined && (
        <div className="phone-mk-futures-price">
          <b data-tone={toneOf(activeQuote.change)}>{formatLevel(activeQuote.price)}</b>
          <span data-tone={toneOf(activeQuote.change)}>
            {signedPoints(activeQuote.change)} ({signedRate(activeQuote.changeRate)})
          </span>
        </div>
      )}

      {!isNightToday && (
        <div className="phone-mk-series-strip" role="list" aria-label="선물 투자자별 누적 순매수">
          {BASE_LINES.map((key) => {
            const val =
              chart === null
                ? null
                : activeStop === null
                  ? lastValue(chart, key)
                  : valueAt(chart, key, activeStop.at);
            return (
              <span key={key} role="listitem" className="phone-mk-series-item" data-line={key}>
                <LineSwatch line={key} />
                <span>{key === "institution" ? "기관" : LINE_LABEL[key]}</span>
                <b data-tone={val === null ? "flat" : toneOf(val)}>
                  {val === null ? MISSING : signedEok(Math.round(val))}
                </b>
              </span>
            );
          })}
        </div>
      )}

      {isToday && (
        <div ref={levelRef} className="phone-mk-plot-box" data-kind="level">
          {isFlowLoading ? (
            <Skeleton label="선물 가격 선을 받는 중" shape="chart" minHeight="var(--mk-flow-level)" />
          ) : chart !== null && layout !== null && chart.levels.length > 0 ? (
            <LevelPlotPane
              chart={chart}
              layout={layout}
              label={chartLabel}
              levelLabel={isNightView ? "야간 선물 가격" : "선물 가격"}
              levelDecimals={2}
              levelBase={levelBase}
              hoveredStop={activeStop}
              onPointerHover={setHoveredStop}
            />
          ) : (
            <div className="mk-lines-empty-flow">
              {isNightView ? "쌓인 야간 선물 시세가 없습니다" : "선물 시세를 기다리는 중입니다"}
            </div>
          )}
        </div>
      )}

      <div ref={flowRef} className="phone-mk-plot-box" data-kind="flow">
        {!flowOn ? (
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
            hoveredStop={activeStop}
            onPointerHover={setHoveredStop}
          />
        ) : (
          <div className="mk-lines-empty-flow">선물 수급 자료가 없습니다</div>
        )}
      </div>

      <div className="phone-mk-xaxis">
        {layout !== null && <PlotXAxis projection={layout.projection} />}
      </div>

      <div className="phone-mk-kv-grid">
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">베이시스</span>
          <span
            className="phone-mk-kv-val"
            data-tone={isNightToday || activeQuote?.basis === undefined ? "flat" : toneOf(activeQuote.basis)}
          >
            {isNightToday || activeQuote?.basis === undefined ? MISSING : signedPoints(activeQuote.basis)}
          </span>
        </div>
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">미결제약정</span>
          <span className="phone-mk-kv-val">
            {activeQuote?.openInterest === undefined ? MISSING : formatCount(activeQuote.openInterest)}
          </span>
        </div>
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">거래량</span>
          <span className="phone-mk-kv-val">
            {activeQuote?.volume === undefined ? MISSING : formatCount(activeQuote.volume)}
          </span>
        </div>
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">VKOSPI</span>
          <span className="phone-mk-kv-val">
            {volatility === null || volatility === undefined ? MISSING : formatLevel(volatility.level)}
          </span>
        </div>
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">외국인 계약</span>
          <span className="phone-mk-kv-val" data-tone={foreignContracts === null ? "flat" : toneOf(foreignContracts)}>
            {foreignContracts === null ? MISSING : formatSignedContractCount(foreignContracts)}
          </span>
        </div>
        <div className="phone-mk-kv-item">
          <span className="phone-mk-kv-key">기관 계약</span>
          <span className="phone-mk-kv-val" data-tone={institutionContracts === null ? "flat" : toneOf(institutionContracts)}>
            {institutionContracts === null ? MISSING : formatSignedContractCount(institutionContracts)}
          </span>
        </div>
      </div>
    </div>
  );
}

export interface PhoneMarketFlowTabProps {
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly selection: TopSelectionControls;
  readonly onOpenPeriodSheet: () => void;
  readonly enabled: boolean;
}

export function PhoneMarketFlowTab({
  period,
  unit,
  selection,
  onOpenPeriodSheet,
  enabled,
}: PhoneMarketFlowTabProps) {
  const [flowMarket, setFlowMarket] = useState<MarketColumnId>("kospi");
  const [spotMarket, setSpotMarket] = useState<Market>("kospi");

  const { receivedDays } = useFlowFigures(spotMarket, period, enabled);

  const handleSelectMarket = (next: MarketColumnId) => {
    setFlowMarket(next);
    if (next === "kospi" || next === "kosdaq") {
      setSpotMarket(next);
    }
  };

  const periodBtnLabel =
    period === "today" || unit === defaultUnitOf(period)
      ? PERIOD_LABEL[period]
      : `${PERIOD_LABEL[period]} · ${FLOW_UNIT_LABEL[unit]}`;

  return (
    <>
      <PhoneIndexStrip
        flowMarket={flowMarket}
        period={period}
        selection={selection}
        onSelectMarket={handleSelectMarket}
        enabled={enabled}
      />

      <section className="phone-mk-sec" aria-label="누가 샀나" data-testid="phone-market-who-bought">
        <div className="phone-mk-sec-top">
          <h2 className="phone-mk-sec-title">누가 샀나</h2>
          <span className="phone-mk-sec-meta">
            {period === "today" ? "오늘 누적" : `최근 ${receivedPeriodLabel(period, receivedDays)} 누적`}
          </span>
        </div>

        <div className="phone-mk-controls-bar">
          <Segmented
            label="수급 시장"
            mode="radio"
            size="sm"
            variant="plain"
            className="phone-mk-seg"
            value={flowMarket}
            options={FLOW_MARKET_OPTIONS}
            onChange={handleSelectMarket}
          />
          <button
            type="button"
            className="phone-mk-period-btn"
            aria-haspopup="dialog"
            data-testid="phone-market-period-trigger"
            onClick={onOpenPeriodSheet}
          >
            <span>{periodBtnLabel}</span>
            <ChevronIcon size={14} />
          </button>
        </div>

        {flowMarket === "futures" ? (
          <PhoneFuturesFlowPanel period={period} unit={unit} selection={selection} enabled={enabled} />
        ) : (
          <PhoneSpotFlowPanel
            market={flowMarket}
            period={period}
            unit={unit}
            selection={selection}
            enabled={enabled}
          />
        )}
      </section>

      <PhoneLeadersBlock
        spotMarket={spotMarket}
        showSpotSwitch={flowMarket === "futures"}
        onSpotMarketChange={setSpotMarket}
        enabled={enabled}
      />

      <PhoneTurnoverCreditBlock period={period} unit={unit} spotMarket={spotMarket} enabled={enabled} />
    </>
  );
}
