import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { useMarketFlow, useMarketIntraday } from "../../session/marketOverview";
import { signedEok, toneOf } from "../market-page/marketFormat";
import {
  DirectionBar,
  EmptyState,
  ErrorState,
  Segmented,
  type SegmentedOption,
  Skeleton,
  Sparkline,
} from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import {
  buildProgramOverview,
  buildProgramSymbolBars,
  formatSignedPairEok,
} from "./flowModel";
import { useWatchlistFlowData } from "./useWatchlistFlowData";

const MARKET_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const SPARK_WIDTH = 358;
const SPARK_HEIGHT = 104;

export interface ProgramSectionProps {
  readonly live: boolean;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

function formatKpiEok(value: number | null): string {
  if (value === null) return "—";
  return signedEok(Math.round(value));
}

export function ProgramSection({ live, onOpenStock }: ProgramSectionProps) {
  const [market, setMarket] = useState<Market>("kospi");
  const flowOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const marketFlow = useMarketFlow(market, "5", { enabled: live && flowOn });
  const marketIntraday = useMarketIntraday(market, { enabled: live && intradayOn });
  const watchFlow = useWatchlistFlowData({ live, leaseQuotes: false });

  const overview = useMemo(
    () => buildProgramOverview(marketFlow.data, marketIntraday.data),
    [marketFlow.data, marketIntraday.data],
  );

  const symbolInfos = useSymbolInfos(watchFlow.symbols);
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
        (code) => nameByCode.get(code) ?? code,
      ),
    [watchFlow.symbols, microProgramMap, nameByCode],
  );

  const maxAbsBar = useMemo(
    () => Math.max(1, ...symbolBars.map((bar) => Math.abs(bar.netEok))),
    [symbolBars],
  );

  const overviewPending = flowOn && marketFlow.isPending && overview.kpis.totalEok === null;
  const overviewFailed = flowOn && marketFlow.isError && overview.kpis.totalEok === null;

  return (
    <div className="phone-flow-scroll" data-testid="flow-program-section">
      <div className="phone-flow-market-switch">
        <Segmented<Market>
          label="시장 선택"
          size="sm"
          options={MARKET_OPTIONS}
          value={market}
          onChange={setMarket}
        />
      </div>

      <section className="phone-flow-card" aria-label="프로그램 누적">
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
          <div data-testid="flow-program-kpis">
            <div className="phone-flow-program-top">
              <span className="phone-flow-program-label">프로그램 누적</span>
              <span className="phone-flow-program-total-group" data-kpi="total">
                <span className="phone-flow-sub">전체</span>
                <strong
                  className="phone-flow-kv-val phone-flow-program-total num"
                  data-tone={overview.kpis.totalEok === null ? "flat" : toneOf(overview.kpis.totalEok)}
                >
                  {formatKpiEok(overview.kpis.totalEok)}
                </strong>
              </span>
            </div>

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

            <div className="phone-flow-program-summary num">
              <span className="phone-flow-program-metric" data-kpi="nonArbitrage">
                <span className="phone-flow-kv-label">비차익</span>
                <span
                  className="phone-flow-kv-val"
                  data-tone={
                    overview.kpis.nonArbitrageEok === null
                      ? "flat"
                      : toneOf(overview.kpis.nonArbitrageEok)
                  }
                >
                  {formatKpiEok(overview.kpis.nonArbitrageEok)}
                </span>
              </span>
              <span className="phone-flow-program-metric" data-kpi="arbitrage">
                <span className="phone-flow-kv-label">차익</span>
                <span
                  className="phone-flow-kv-val"
                  data-tone={
                    overview.kpis.arbitrageEok === null
                      ? "flat"
                      : toneOf(overview.kpis.arbitrageEok)
                  }
                >
                  {formatKpiEok(overview.kpis.arbitrageEok)}
                </span>
              </span>
            </div>
          </div>
        )}
      </section>

      <section
        className="phone-flow-card"
        aria-label="종목별 프로그램 순매수"
        data-testid="flow-program-symbols"
      >
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>종목별 순매수</span>
            <span className="phone-flow-sub">관심종목, 억 원</span>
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
                    width="100%"
                    label={`${bar.name} 프로그램 순매수 ${formatSignedPairEok(bar.netEok)}`}
                  />
                  <span className="phone-flow-bar-val num" data-tone={bar.direction}>
                    {formatSignedPairEok(bar.netEok)}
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
