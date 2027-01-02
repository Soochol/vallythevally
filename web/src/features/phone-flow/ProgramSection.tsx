import { useEffect, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { shownPriceOf } from "../../lib/expectedQuote";
import { formatKstClock } from "../../lib/time";
import { useMarketFlow, useMarketIntraday } from "../../session/marketOverview";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useLiveQuote } from "../heatmap-page/useLiveQuote";
import {
  EmptyState,
  ErrorState,
  PHONE_COLUMN_WIDTH,
  PhoneTable,
  type PhoneTableSort,
  Skeleton,
  StockPriceCell,
  StockRateCell,
} from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import {
  buildProgramKindRows,
  buildProgramSymbolRows,
  buildProgramTimeRows,
  type ProgramKindRow,
  type ProgramSymbolRow,
  type ProgramTimeRow,
} from "./flowModel";
import { sortByValue } from "../../lib/sortByValue";
import { FlowValue } from "./FlowValue";
import { useWatchlistFlowData } from "./useWatchlistFlowData";

export interface ProgramSectionProps {
  readonly live: boolean;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

type SymbolColumnKey = "name" | "price" | "changeRate" | "program";

const MARKET_COLUMN_WIDTH = 82;

function symbolSortValue(row: ProgramSymbolRow, key: SymbolColumnKey): number | string | null {
  if (key === "name") return row.name;
  if (key === "program") return row.netEok;
  const shown = shownPriceOf(liveQuoteOf(quoteBook.get(row.symbol)));
  return key === "price" ? shown.price : shown.changeRate;
}

function SymbolPrice({ code }: { readonly code: SymbolCode }) {
  return <StockPriceCell code={code} quote={useLiveQuote(code)} />;
}

function SymbolRate({ code }: { readonly code: SymbolCode }) {
  return <StockRateCell quote={useLiveQuote(code)} />;
}

export function ProgramSection({ live, onOpenStock }: ProgramSectionProps) {
  const flowOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const kospiFlow = useMarketFlow("kospi", "5", { enabled: live && flowOn });
  const kosdaqFlow = useMarketFlow("kosdaq", "5", { enabled: live && flowOn });
  const kospiIntraday = useMarketIntraday("kospi", { enabled: live && intradayOn });
  const kosdaqIntraday = useMarketIntraday("kosdaq", { enabled: live && intradayOn });
  const watchFlow = useWatchlistFlowData({ live, leaseQuotes: false });

  const kindRows = useMemo(
    () =>
      buildProgramKindRows(
        { flowCard: kospiFlow.data, intraday: kospiIntraday.data },
        { flowCard: kosdaqFlow.data, intraday: kosdaqIntraday.data },
      ),
    [kospiFlow.data, kospiIntraday.data, kosdaqFlow.data, kosdaqIntraday.data],
  );
  const timeRows = useMemo(() => buildProgramTimeRows(kospiIntraday.data), [kospiIntraday.data]);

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

  const symbolRows = useMemo(
    () => buildProgramSymbolRows(watchFlow.symbols, microProgramMap, (code) => nameByCode.get(code) ?? code),
    [watchFlow.symbols, microProgramMap, nameByCode],
  );
  const [sort, setSort] = useState<PhoneTableSort<SymbolColumnKey> | null>({ key: "program", direction: "desc" });
  const shownSymbolRows = useMemo(
    () =>
      sort === null
        ? symbolRows
        : sortByValue(symbolRows, sort.direction, (row) => symbolSortValue(row, sort.key)),
    [symbolRows, sort],
  );

  const quoteCodes = useMemo(() => symbolRows.map((row) => row.symbol), [symbolRows]);
  const quoteKey = quoteCodes.join(",");
  useEffect(() => {
    if (!live || quoteKey === "") return;
    return quoteBook.lease(quoteKey.split(","));
  }, [live, quoteKey]);

  const hasKinds = kindRows.some((row) => row.sumEok !== null || row.kospiEok !== null || row.kosdaqEok !== null);
  const overviewPending = flowOn && (kospiFlow.isPending || kosdaqFlow.isPending) && !hasKinds;
  const overviewFailed = flowOn && (kospiFlow.isError || kosdaqFlow.isError) && !hasKinds;

  return (
    <div className="phone-flow-scroll" data-testid="flow-program-section">
      <section className="phone-flow-card" aria-label="프로그램 누적">
        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 시장 프로그램 집계를 볼 수 없습니다" />
        ) : overviewPending ? (
          <Skeleton shape="row" rows={3} label="프로그램 집계를 불러오는 중입니다" />
        ) : overviewFailed ? (
          <ErrorState
            message="프로그램 집계를 불러오지 못했습니다"
            retry={() => {
              void kospiFlow.refetch();
              void kosdaqFlow.refetch();
              void kospiIntraday.refetch();
              void kosdaqIntraday.refetch();
            }}
          />
        ) : (
          <div data-testid="flow-program-kpis">
            <PhoneTable<ProgramKindRow>
              flow
              density="compact"
              ariaLabel="시장별 프로그램 순매수"
              rows={kindRows}
              getRowKey={(row) => row.kind}
              rowData={(row) => ({ "data-kpi": row.kind })}
              columns={[
                { key: "kind", label: "구분", render: (row) => row.label },
                { key: "kospi", label: "코스피 억", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.kospiEok} /> },
                { key: "kosdaq", label: "코스닥 억", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.kosdaqEok} /> },
                { key: "sum", label: "합계 억", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.sumEok} /> },
              ]}
            />
          </div>
        )}
      </section>

      <section className="phone-flow-card" aria-label="시각별 누적" data-testid="flow-program-times">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>시각별 누적</span>
            <span className="phone-flow-sub">코스피, 억 원</span>
          </h2>
        </div>
        {timeRows.length === 0 ? (
          <EmptyState kind="waiting" title="오늘 프로그램 누적을 기다리는 중입니다" />
        ) : (
          <PhoneTable<ProgramTimeRow>
            flow
            density="compact"
            ariaLabel="시각별 프로그램 누적"
            rows={timeRows}
            getRowKey={(row) => String(row.at)}
            columns={[
              { key: "time", label: "시각", render: (row) => <span className="num">{formatKstClock(row.at)}</span> },
              { key: "total", label: "전체", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.totalEok} /> },
              { key: "nonArbitrage", label: "비차익", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.nonArbitrageEok} /> },
              { key: "arbitrage", label: "차익", numeric: true, width: MARKET_COLUMN_WIDTH, render: (row) => <FlowValue value={row.arbitrageEok} /> },
            ]}
          />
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
            <span className="phone-flow-sub">관심종목</span>
          </h2>
        </div>

        {symbolRows.length === 0 ? (
          <EmptyState kind="none" title="표시할 종목별 프로그램 자료가 없습니다">
            <p>관심종목의 프로그램 순매수가 들어오면 표로 보입니다.</p>
          </EmptyState>
        ) : (
          <PhoneTable<ProgramSymbolRow, SymbolColumnKey>
            flow
            density="compact"
            ariaLabel="종목별 프로그램 순매수 표"
            rows={shownSymbolRows}
            getRowKey={(row) => row.symbol}
            rowData={(row) => ({ "data-symbol": row.symbol })}
            sort={sort}
            onSortChange={setSort}
            onRowClick={(row) => onOpenStock(row.symbol)}
            columns={[
              {
                key: "name",
                label: "종목",
                sortable: true,
                defaultSort: "asc",
                render: (row) => (
                  <span className="phone-flow-name" data-symbol-name="">
                    {row.name}
                  </span>
                ),
              },
              { key: "price", label: "현재가", numeric: true, sortable: true, width: PHONE_COLUMN_WIDTH.price, render: (row) => <SymbolPrice code={row.symbol} /> },
              { key: "changeRate", label: "등락률", numeric: true, sortable: true, width: PHONE_COLUMN_WIDTH.rate, render: (row) => <SymbolRate code={row.symbol} /> },
              { key: "program", label: "프로그램 억", numeric: true, sortable: true, width: 98, render: (row) => <FlowValue value={row.netEok} digits={1} /> },
            ]}
          />
        )}
      </section>
    </div>
  );
}
