import { useId, useMemo, useRef } from "react";
import { Link } from "react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { useElementSize } from "../heatmap-page/useElementSize";
import type { IntradayFeedResult } from "../index-intraday/intradayData";
import { formatLevel, signedEok, signedPoints, signedRate } from "../market-page/marketFormat";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { DirectionBar } from "../phone-ui/DirectionBar";
import { Sparkline } from "../phone-ui/Sparkline";
import { Badge } from "../ui/Badge";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import {
  buildHomeInvestorRows,
  buildIndexSummaryRows,
  buildIntradayChartGeometry,
  HOME_MARKET_TABS,
  type HomeIndexRow,
  type HomeMarketTab,
} from "./homeModel";

const CHART_WIDTH = 560;
const CHART_HEIGHT = 160;
const SPARK_WIDTH = 64;
const SPARK_HEIGHT = 22;

const MARKET_TAB_ITEMS = HOME_MARKET_TABS.map((tab) => ({ id: tab.id, label: tab.label }));

const isMarketTab = (id: string): id is HomeMarketTab => id === "kospi" || id === "kosdaq";

export interface HomeMarketSummaryProps {
  readonly selectedMarket: HomeMarketTab;
  readonly onSelectMarket: (market: HomeMarketTab) => void;
  readonly kospiQuery: UseQueryResult<MarketOverviewIndexCard>;
  readonly kosdaqQuery: UseQueryResult<MarketOverviewIndexCard>;
  readonly flowQuery: UseQueryResult<MarketOverviewFlowCard>;
  readonly intraday: IntradayFeedResult;
  readonly connected: boolean;
  readonly indexOn: boolean;
  readonly flowOn: boolean;
  readonly receivedAt: number | null;
}

export function HomeMarketSummary({
  selectedMarket,
  onSelectMarket,
  kospiQuery,
  kosdaqQuery,
  flowQuery,
  intraday,
  connected,
  indexOn,
  flowOn,
  receivedAt,
}: HomeMarketSummaryProps) {
  const sendSymbol = useSendSymbol();
  const tabPrefix = useId();
  const chartBox = useRef<HTMLDivElement>(null);
  const chartSize = useElementSize(chartBox);
  const chartW = chartSize.w > 0 ? chartSize.w : CHART_WIDTH;
  const chartH = chartSize.h > 0 ? chartSize.h : CHART_HEIGHT;
  const selectedQuery = selectedMarket === "kospi" ? kospiQuery : kosdaqQuery;
  const selectedCard = selectedQuery.data;
  const selectedIndex = selectedCard?.index.status === "ok" ? selectedCard.index.value : null;

  const summaryRows = useMemo(
    () =>
      buildIndexSummaryRows({
        kospiCard: kospiQuery.data,
        kosdaqCard: kosdaqQuery.data,
        intradaySeries: intraday.series,
      }),
    [kospiQuery.data, kosdaqQuery.data, intraday.series],
  );

  const selectedRow =
    summaryRows.find((row): row is HomeIndexRow => row.kind === "index" && row.id === selectedMarket)
    ?? (summaryRows[0] as HomeIndexRow);
  const runtime = intraday.series[selectedMarket];
  const chartPoints = runtime?.data?.points ?? [];
  const baseClose = runtime?.data?.base ?? selectedRow.prevClose;

  const geometry = useMemo(
    () => buildIntradayChartGeometry(chartPoints, baseClose, chartW, chartH),
    [chartPoints, baseClose, chartW, chartH],
  );

  const marketFlow = flowQuery.data?.context.market === selectedMarket ? flowQuery.data : undefined;
  const investorSummary = useMemo(
    () => buildHomeInvestorRows(selectedCard, marketFlow),
    [selectedCard, marketFlow],
  );

  const hasAnyIndexData = summaryRows.some((row) =>
    row.kind === "index" ? row.level !== null : row.hasData,
  );
  const chartLoading = connected && indexOn && (runtime?.loading === true || selectedQuery.isPending) && geometry.empty;
  const chartError = connected && indexOn && geometry.empty && (runtime?.error !== null && runtime?.error !== undefined);
  const basisLabel =
    !connected
      ? "연결 안 됨"
      : intraday.priorDayLabel !== null
        ? `${intraday.priorDayLabel} 종가 기준`
        : "장중 · 1분";

  return (
    <section className="home-card" data-home-section="market" aria-label="시장 요약">
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h2 className="home-card-title">시장 요약</h2>
          {hasAnyIndexData && receivedAt !== null && (
            <DataAgeNote recordedAt={receivedAt} cadence="marketOverview" />
          )}
        </div>
        <Link to="/market" className="home-more-link">
          더 보기 →
        </Link>
      </div>

      <div className="home-market-grid">
        <div
          className="home-chart-panel"
          id={panelDomId(tabPrefix, selectedMarket)}
          role="tabpanel"
          aria-labelledby={tabDomId(tabPrefix, selectedMarket)}
        >
          <div className="home-chart-top">
            <Tabs
              label="지수 선택"
              idPrefix={tabPrefix}
              items={MARKET_TAB_ITEMS}
              value={selectedMarket}
              onChange={(next) => {
                if (isMarketTab(next)) onSelectMarket(next);
              }}
            />
            {selectedIndex?.basis === "nxtPreMarket" && <Badge tone="accent">NXT 장전</Badge>}
            <span className="home-basis-note">{basisLabel}</span>
          </div>

          <div className="home-index-headline">
            <strong className="home-headline-level num" data-testid="home-index-level">
              {selectedRow.level === null ? "—" : formatLevel(selectedRow.level)}
            </strong>
            {selectedRow.pointChange !== null && selectedRow.changeRate !== null ? (
              <span className="home-headline-change num" data-tone={selectedRow.direction}>
                {signedPoints(selectedRow.pointChange)} ({signedRate(selectedRow.changeRate)})
              </span>
            ) : (
              <span className="home-headline-change num" data-tone="flat">
                —
              </span>
            )}
          </div>

          <div className="home-intraday-box" ref={chartBox}>
            {!connected ? (
              <EmptyState kind="none" title="시세에 연결되지 않았습니다" />
            ) : !indexOn ? (
              <EmptyState kind="none" title="지금 연결에서는 지수를 볼 수 없습니다" />
            ) : chartLoading ? (
              <Skeleton label="장중 지수를 불러오는 중" shape="chart" minHeight={CHART_HEIGHT} />
            ) : chartError ? (
              <ErrorState
                message="장중 지수를 받지 못했습니다"
                retry={() => intraday.retrySeries(selectedMarket)}
              />
            ) : geometry.empty ? (
              <EmptyState kind="none" title="장중 지수 자료가 없습니다" />
            ) : (
              <svg
                className="home-intraday-svg"
                viewBox={`0 0 ${chartW} ${chartH}`}
                role="img"
                aria-label={`${selectedRow.label} 장중 지수 추이`}
                data-direction={selectedRow.direction}
              >
                {geometry.baselineY !== null && (
                  <line
                    className="home-intraday-base"
                    x1={0}
                    x2={chartW}
                    y1={geometry.baselineY}
                    y2={geometry.baselineY}
                  />
                )}
                <path className="home-intraday-area" d={geometry.areaPath} />
                <path
                  className="home-intraday-line"
                  d={geometry.linePath}
                  vectorEffect="non-scaling-stroke"
                />
                {geometry.endX !== null && geometry.endY !== null && (
                  <circle className="home-intraday-dot" cx={geometry.endX} cy={geometry.endY} r={3.5} />
                )}
              </svg>
            )}
          </div>
        </div>

        <div className="home-market-side">
          <ul className="home-index-list" aria-label="주요 지수">
            {summaryRows.map((row) => {
              if (row.kind === "index") {
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      className="home-index-row home-index-row-action"
                      data-home-index={row.id}
                      onClick={() => sendSymbol({ code: row.symbol, name: row.label })}
                    >
                      <span className="home-index-name">{row.label}</span>
                      <span className="home-index-spark">
                        {row.spark.length > 0 && (
                          <Sparkline
                            values={row.spark}
                            prevClose={row.prevClose}
                            direction={row.direction}
                            width={SPARK_WIDTH}
                            height={SPARK_HEIGHT}
                          />
                        )}
                      </span>
                      <span className="home-index-nums">
                        <span className="home-index-val num">
                          {row.level === null ? "—" : formatLevel(row.level)}
                        </span>
                        <span
                          className="home-index-rate num"
                          data-tone={row.changeRate === null ? "flat" : row.direction}
                        >
                          {row.changeRate === null ? "—" : signedRate(row.changeRate)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              }

              return (
                <li key={row.id} className="home-index-row" data-home-index={row.id}>
                  <span className="home-index-name">{row.label}</span>
                  <span className="home-index-spark" />
                  <span className="home-index-nums">
                    <span className="home-index-val num">{row.valueText}</span>
                    <span className="home-index-rate num" data-tone={row.direction}>
                      {row.secondaryText}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="home-investor-block" aria-label="투자자 순매수">
            <div className="home-investor-top">
              <span className="home-investor-title">
                {selectedRow.label} 투자자 순매수
              </span>
              <span className="home-investor-unit">억원</span>
            </div>
            {!connected || !flowOn ? (
              <div className="home-investor-empty">
                {!connected ? "시세 연결 후 표시됩니다" : "지금 연결에서는 수급을 볼 수 없습니다"}
              </div>
            ) : (
              <ul className="home-investor-list">
                {investorSummary.rows.map((row) => (
                  <li key={row.subject} className="home-investor-row" data-investor={row.subject}>
                    <span className="home-investor-name">
                      <span className="home-inv-dot" data-subject={row.subject} aria-hidden="true" />
                      {row.label}
                    </span>
                    <DirectionBar
                      value={row.valueEok ?? 0}
                      maxAbs={investorSummary.maxAbs > 0 ? investorSummary.maxAbs : 1}
                      width={92}
                    />
                    <span className="home-investor-val num" data-tone={row.direction}>
                      {row.valueEok === null ? "—" : signedEok(row.valueEok)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
