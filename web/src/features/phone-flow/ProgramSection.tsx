import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import { useMarketFlow, useMarketIntraday } from "../../api/marketOverview";
import { useSymbolInfos } from "../../api/queries";
import { isIndexCode } from "../../lib/symbol";
import { useFrameFold } from "../../lib/useFrameFold";
import { useMarketSourceRevision } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { kstDateOf } from "../brokers/history";
import { signedEok, toneOf } from "../market-page/marketFormat";
import { createFeedGapGate } from "../status/feedLoss";
import { formatQuantity, withSign } from "../market-window/format";
import {
  DirectionBar,
  EmptyState,
  ErrorState,
  Segmented,
  type SegmentedOption,
  Skeleton,
  Sparkline,
} from "../phone-ui";
import {
  EMPTY_PROGRAM_LIVE,
  eokFromMillionWon,
  formatEokAmount,
  historyRows,
  isHistoryFresherThanLive,
  keepProgramHistory,
  type ProgramLiveState,
  reduceProgramLive,
} from "../program/program";
import { useOverviewOn } from "../status/marketFeed";
import { buildProgramOverview, buildProgramSymbolBars } from "./flowModel";
import { useWatchlistFlowData } from "./useWatchlistFlowData";

const MARKET_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const SPARK_WIDTH = 358;
const SPARK_HEIGHT = 84;
const PROGRAM_HISTORY_STALE_MS = 15_000;

export interface ProgramSectionProps {
  readonly live: boolean;
  readonly symbol: SymbolCode;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

function usePhoneSymbolProgram(code: SymbolCode, live: boolean) {
  const validSymbol = !isIndexCode(code);
  const active = live && validSymbol;
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = useMemo(() => kstDateOf(serverNow(serverTimeOrigin)), [serverTimeOrigin]);
  const sourceRevision = useMarketSourceRevision();
  const [liveState, foldLive, commitLive] = useFrameFold<ProgramLiveState>(() => EMPTY_PROGRAM_LIVE);
  const resetKeyRef = useRef(`${code}:${today}:${sourceRevision}`);

  const history = useQuery({
    queryKey: ["program-trades", code, today, sourceRevision],
    queryFn: ({ signal }) =>
      getJson<ProgramTradeTimeline>(`/api/symbols/${encodeURIComponent(code)}/program-trades`, signal),
    enabled: active,
    staleTime: PROGRAM_HISTORY_STALE_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });

  useEffect(() => {
    const key = `${code}:${today}:${sourceRevision}`;
    if (resetKeyRef.current !== key) {
      resetKeyRef.current = key;
      commitLive(() => EMPTY_PROGRAM_LIVE);
    }
    if (!active) return;

    const gaps = createFeedGapGate({ open: (at) => foldLive((state) => reduceProgramLive(state, { type: "gap", at })) });
    const stopFeed = marketSocket.subscribeFeed({ symbol: code, kind: "program" }, (message) => {
      if (message.type === "feed_program") {
        gaps.delivered();
        if (kstDateOf(message.row.t * 1000) !== today) return;
        foldLive((state) => reduceProgramLive(state, { type: "row", row: message.row }));
      } else if (message.type === "feed_link") {
        if (message.live) gaps.restored(message.at);
        else gaps.lost(message.at, message.reason);
      } else if (message.type === "feed_subscribed") {
        gaps.subscribed();
      } else if (message.type === "resync") {
        gaps.restored(Math.floor(Date.now() / 1000));
      }
    });

    return () => {
      stopFeed();
      gaps.dispose();
    };
  }, [code, today, sourceRevision, active, foldLive, commitLive]);

  const past = useMemo(
    () => historyRows(history.data?.points ?? [], history.data?.truncated === true),
    [history.data],
  );
  const isFallbackHistory = history.data?.date !== undefined && history.data.date !== today;
  const historyAhead = useMemo(
    () => isHistoryFresherThanLive(past, liveState, isFallbackHistory),
    [past, liveState, isFallbackHistory],
  );
  const keptHistory = useMemo(
    () => (historyAhead ? past : keepProgramHistory(past, liveState.firstLiveTime, isFallbackHistory)),
    [historyAhead, past, liveState.firstLiveTime, isFallbackHistory],
  );
  const latest = historyAhead ? keptHistory.at(-1) : (liveState.latest ?? keptHistory.at(-1));

  return { latest, validSymbol };
}

function formatKpiEok(value: number | null): string {
  if (value === null) return "—";
  const prefix = value > 0 ? "▲ " : value < 0 ? "▼ " : "";
  return `${prefix}${signedEok(Math.round(value))}`;
}

export function ProgramSection({ live, symbol, onOpenStock }: ProgramSectionProps) {
  const [market, setMarket] = useState<Market>("kospi");
  const flowOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const marketFlow = useMarketFlow(market, "5", { enabled: live && flowOn });
  const marketIntraday = useMarketIntraday(market, { enabled: live && intradayOn });
  const symbolProgram = usePhoneSymbolProgram(symbol, live);
  const watchFlow = useWatchlistFlowData({ live, leaseQuotes: false });

  const overview = useMemo(
    () => buildProgramOverview(marketFlow.data, marketIntraday.data),
    [marketFlow.data, marketIntraday.data],
  );

  const requestedCodes = useMemo(() => {
    const set = new Set<SymbolCode>(watchFlow.symbols);
    if (!isIndexCode(symbol)) set.add(symbol);
    return [...set];
  }, [watchFlow.symbols, symbol]);

  const symbolInfos = useSymbolInfos(requestedCodes);
  const nameByCode = useMemo(() => {
    const map = new Map<SymbolCode, string>();
    for (const info of symbolInfos) map.set(info.code, info.name);
    return map;
  }, [symbolInfos]);

  const microProgramMap = useMemo(() => {
    const map = new Map<SymbolCode, number>();
    for (const [code, entry] of watchFlow.microBySymbol) {
      if (entry.programNetMillionWon !== undefined) map.set(code, entry.programNetMillionWon);
    }
    return map;
  }, [watchFlow.microBySymbol]);

  const symbolBars = useMemo(
    () =>
      buildProgramSymbolBars(
        watchFlow.symbols,
        microProgramMap,
        symbolProgram.latest
          ? { symbol, netAmountMillionWon: symbolProgram.latest.netAmountMillionWon }
          : null,
        (code) => nameByCode.get(code) ?? code,
      ),
    [watchFlow.symbols, microProgramMap, symbolProgram.latest, symbol, nameByCode],
  );

  const maxAbsBar = useMemo(
    () => Math.max(1, ...symbolBars.map((bar) => Math.abs(bar.netEok))),
    [symbolBars],
  );

  const overviewPending = flowOn && marketFlow.isPending && overview.kpis.totalEok === null;
  const overviewFailed = flowOn && marketFlow.isError && overview.kpis.totalEok === null;

  const activeLatest = symbolProgram.latest;

  return (
    <div className="phone-flow-scroll" data-testid="flow-program-section">
      <section className="phone-flow-card" aria-label="프로그램 누적">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>프로그램 누적</span>
            <span className="phone-flow-sub">억 원</span>
          </h2>
          <Segmented<Market>
            label="시장 선택"
            size="sm"
            options={MARKET_OPTIONS}
            value={market}
            onChange={setMarket}
          />
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 시장 프로그램 집계를 볼 수 없습니다" />
        ) : overviewPending ? (
          <Skeleton shape="chart" rows={2} label="프로그램 집계를 불러오는 중입니다" />
        ) : overviewFailed ? (
          <ErrorState
            message="프로그램 집계를 불러오지 못했습니다"
            retry={() => {
              void marketFlow.refetch();
              void marketIntraday.refetch();
            }}
          />
        ) : (
          <>
            <div className="phone-flow-spark-host" data-testid="flow-program-line">
              {overview.lineValues.length >= 2 ? (
                <Sparkline
                  values={overview.lineValues}
                  prevClose={0}
                  direction={overview.direction}
                  width={SPARK_WIDTH}
                  height={SPARK_HEIGHT}
                  filled
                  label="프로그램 누적 추이선"
                  className="phone-flow-spark-svg"
                />
              ) : (
                <EmptyState kind="waiting" title="오늘 프로그램 누적선을 기다리는 중입니다" />
              )}
            </div>

            <div className="phone-flow-kv3" data-testid="flow-program-kpis">
              <div className="phone-flow-kv" data-kpi="total">
                <span
                  className="phone-flow-kv-val num"
                  data-tone={overview.kpis.totalEok === null ? "flat" : toneOf(overview.kpis.totalEok)}
                >
                  {formatKpiEok(overview.kpis.totalEok)}
                </span>
                <span className="phone-flow-kv-label">전체</span>
              </div>
              <div className="phone-flow-kv" data-kpi="nonArbitrage">
                <span
                  className="phone-flow-kv-val num"
                  data-tone={overview.kpis.nonArbitrageEok === null ? "flat" : toneOf(overview.kpis.nonArbitrageEok)}
                >
                  {formatKpiEok(overview.kpis.nonArbitrageEok)}
                </span>
                <span className="phone-flow-kv-label">비차익</span>
              </div>
              <div className="phone-flow-kv" data-kpi="arbitrage">
                <span
                  className="phone-flow-kv-val num"
                  data-tone={overview.kpis.arbitrageEok === null ? "flat" : toneOf(overview.kpis.arbitrageEok)}
                >
                  {formatKpiEok(overview.kpis.arbitrageEok)}
                </span>
                <span className="phone-flow-kv-label">차익</span>
              </div>
            </div>
          </>
        )}

        {symbolProgram.validSymbol && activeLatest !== undefined && (() => {
          const netEok = eokFromMillionWon(activeLatest.netAmountMillionWon);
          return (
            <button
              type="button"
              className="phone-flow-symbol-banner"
              data-testid="flow-program-active-symbol"
              onClick={() => onOpenStock(symbol)}
            >
              <span className="phone-flow-symbol-left">
                <span className="phone-flow-bar-name">{nameByCode.get(symbol) ?? symbol}</span>
                <span className="phone-flow-sub num">
                  순매수 {withSign(activeLatest.netQty, formatQuantity(Math.abs(activeLatest.netQty)))}주
                </span>
              </span>
              <span className="phone-flow-symbol-right">
                <span className="phone-flow-bar-val num" data-tone={toneOf(netEok)}>
                  {withSign(netEok, formatEokAmount(Math.abs(netEok)))}
                </span>
              </span>
            </button>
          );
        })()}
      </section>

      <section className="phone-flow-card" aria-label="종목별 프로그램 순매수" data-testid="flow-program-symbols">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>종목별 순매수</span>
            <span className="phone-flow-sub">관심종목 · 억 원</span>
          </h2>
        </div>

        {symbolBars.length === 0 ? (
          <EmptyState kind="none" title="표시할 종목별 프로그램 자료가 없습니다">
            <p>관심종목의 프로그램 순매수가 들어오면 방향 막대로 보입니다.</p>
          </EmptyState>
        ) : (
          <ul className="phone-flow-bar-list">
            {symbolBars.map((bar) => (
              <li key={bar.symbol}>
                <button
                  type="button"
                  className="phone-flow-bar-row"
                  data-row={bar.symbol}
                  data-symbol={bar.symbol}
                  onClick={() => onOpenStock(bar.symbol)}
                >
                  <span className="phone-flow-bar-name" data-symbol-name="">
                    {bar.name}
                  </span>
                  <DirectionBar
                    value={bar.netEok}
                    maxAbs={maxAbsBar}
                    width={96}
                    label={`${bar.name} 프로그램 순매수 ${signedEok(bar.netEok)}`}
                  />
                  <span className="phone-flow-bar-val num" data-tone={bar.direction}>
                    {bar.netEok > 0 ? "▲ " : bar.netEok < 0 ? "▼ " : ""}
                    {signedEok(bar.netEok)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
