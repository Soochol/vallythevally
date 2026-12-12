import { useMemo, useState } from "react";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { Market } from "../../api/generated/Market";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useMarketFlow } from "../../session/marketOverview";
import { useSymbolInfos } from "../../api/queries";
import { isIndexCode } from "../../lib/symbol";
import {
  formatDayShort,
  formatInvestorValue,
  investorFieldValue,
  UNIT_SUFFIX,
  valueTone,
} from "../investors/columns";
import { useInvestorDays } from "../investors/useInvestorDays";
import { signedEok } from "../market-page/marketFormat";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import {
  DirectionBar,
  EmptyState,
  ErrorState,
  PhoneTable,
  type PhoneTableColumn,
  type PhoneTableSort,
  Segmented,
  type SegmentedOption,
  Skeleton,
} from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import {
  buildMarketActorTotals,
  buildTopInvestorBars,
  INVESTOR_ACTOR_COLUMNS,
  type InvestorTableColumnKey,
  sortInvestorDays,
} from "./investorBrokerModel";

type InvestorsViewMode = "top7" | "all";

const MARKET_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const VIEW_OPTIONS: readonly SegmentedOption<InvestorsViewMode>[] = [
  { value: "top7", label: "주요 7" },
  { value: "all", label: "전체" },
];

const TABLE_ROW_CAP = 20;

export interface InvestorsSectionProps {
  readonly live: boolean;
  readonly symbol: SymbolCode;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

export function InvestorsSection({ live, symbol, onOpenStock }: InvestorsSectionProps) {
  const [market, setMarket] = useState<Market>("kospi");
  const [viewMode, setViewMode] = useState<InvestorsViewMode>("top7");
  const [sort, setSort] = useState<PhoneTableSort<InvestorTableColumnKey> | null>({
    key: "day",
    direction: "desc",
  });

  const density = usePhoneShellStore((state) => state.density);
  const flowOn = useOverviewOn("flow");
  const marketFlow = useMarketFlow(market, "5", { enabled: live && flowOn });
  const validSymbol = !isIndexCode(symbol);
  const investorDays = useInvestorDays(symbol, "eok", live && validSymbol, live);

  const symbolInfos = useSymbolInfos(validSymbol ? [symbol] : []);
  const symbolName = symbolInfos[0]?.name ?? symbol;

  const marketTotals = useMemo(() => buildMarketActorTotals(marketFlow.data), [marketFlow.data]);
  const marketMaxAbs = useMemo(
    () => Math.max(1, ...marketTotals.map((item) => Math.abs(item.eok ?? 0))),
    [marketTotals],
  );

  const latestDay = investorDays.rows[0];
  const top7Bars = useMemo(() => buildTopInvestorBars(latestDay, 7), [latestDay]);
  const top7MaxAbs = useMemo(
    () => Math.max(1, ...top7Bars.map((bar) => Math.abs(bar.value))),
    [top7Bars],
  );

  const tableRows = useMemo(
    () => sortInvestorDays(investorDays.rows.slice(0, TABLE_ROW_CAP), sort),
    [investorDays.rows, sort],
  );

  const unit = investorDays.effectiveViewUnit;
  const unitSuffix = UNIT_SUFFIX[unit];

  const tableColumns = useMemo<
    readonly [PhoneTableColumn<InvestorDay, InvestorTableColumnKey>, ...PhoneTableColumn<InvestorDay, InvestorTableColumnKey>[]]
  >(
    () => [
      {
        key: "day",
        label: "일자",
        align: "left",
        sortable: true,
        render: (row) => <span className="num">{formatDayShort(row.day)}</span>,
      },
      ...INVESTOR_ACTOR_COLUMNS.map(
        (col): PhoneTableColumn<InvestorDay, InvestorTableColumnKey> => ({
          key: col.key,
          label: col.label,
          align: "right",
          numeric: true,
          sortable: true,
          render: (row) => {
            const val = investorFieldValue(row, col.key);
            const tone = valueTone(val);
            return (
              <span className="phone-flow-cell-val num" data-tone={tone}>
                {val > 0 ? "▲ " : val < 0 ? "▼ " : ""}
                {formatInvestorValue(val, unit)}
              </span>
            );
          },
        }),
      ),
    ],
    [unit],
  );

  return (
    <div className="phone-flow-scroll" data-testid="flow-investors-section">
      <section className="phone-flow-card" aria-label="시장 주체별 순매수" data-testid="flow-investors-market">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>시장 표본</span>
            <span className="phone-flow-sub">5거래일 · 억 원</span>
          </h2>
          <Segmented<Market>
            label="투자자 시장 선택"
            size="sm"
            options={MARKET_OPTIONS}
            value={market}
            onChange={setMarket}
          />
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 시장 표본 집계를 볼 수 없습니다" />
        ) : marketFlow.isPending && marketTotals.length === 0 ? (
          <Skeleton shape="row" rows={4} label="시장 주체별 순매수를 불러오는 중입니다" />
        ) : marketFlow.isError && marketTotals.length === 0 ? (
          <ErrorState message="시장 표본을 불러오지 못했습니다" retry={() => void marketFlow.refetch()} />
        ) : (
          <ul className="phone-flow-bar-list">
            {marketTotals.map((item, index) => (
              <li key={item.subject} className="phone-flow-actor-row" data-subject={item.subject}>
                <span className="phone-flow-actor-label">
                  <span className="phone-flow-swatch" data-series={index + 1} aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                <DirectionBar
                  value={item.eok ?? 0}
                  maxAbs={marketMaxAbs}
                  width={112}
                  label={`${item.label} 순매수 ${item.eok === null ? "없음" : signedEok(item.eok)}`}
                />
                <span className="phone-flow-bar-val num" data-tone={item.direction}>
                  {item.eok === null ? "—" : `${item.eok > 0 ? "▲ " : item.eok < 0 ? "▼ " : ""}${signedEok(item.eok)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="phone-flow-card" aria-label="투자자별 순매수 13주체" data-testid="flow-investors-actors">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>투자자별 순매수</span>
            <span className="phone-flow-sub">{validSymbol ? `${symbolName} · ${unitSuffix}` : "종목 선택 필요"}</span>
          </h2>
          <Segmented<InvestorsViewMode>
            label="투자자 보기 방식"
            size="sm"
            options={VIEW_OPTIONS}
            value={viewMode}
            onChange={setViewMode}
          />
        </div>

        {!validSymbol ? (
          <EmptyState kind="none" title="개별 종목을 선택하면 13주체 순매수가 보입니다" />
        ) : investorDays.isPending && investorDays.rows.length === 0 ? (
          <Skeleton shape="row" rows={7} label="투자자별 순매수를 불러오는 중입니다" />
        ) : investorDays.isError && investorDays.rows.length === 0 ? (
          <ErrorState message="투자자별 순매수를 불러오지 못했습니다" retry={investorDays.refetch} />
        ) : latestDay === undefined ? (
          <EmptyState kind="none" title="투자자별 순매수 자료가 없습니다" />
        ) : viewMode === "top7" ? (
          <>
            <ul className="phone-flow-bar-list" data-testid="flow-investors-top7">
              {top7Bars.map((bar) => (
                <li key={bar.key} className="phone-flow-actor-row" data-actor={bar.key}>
                  <span className="phone-flow-actor-label">
                    <span className="phone-flow-swatch" data-series={bar.seriesIndex} aria-hidden="true" />
                    <span>{bar.label}</span>
                  </span>
                  <DirectionBar
                    value={bar.value}
                    maxAbs={top7MaxAbs}
                    width={112}
                    label={`${bar.label} 순매수 ${formatInvestorValue(bar.value, unit)}${unitSuffix}`}
                  />
                  <span className="phone-flow-bar-val num" data-tone={bar.direction}>
                    {bar.value > 0 ? "▲ " : bar.value < 0 ? "▼ " : ""}
                    {formatInvestorValue(bar.value, unit)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="phone-flow-actors-foot">
              <span className="phone-flow-sub">13주체 가운데 크기 순 7개 · {formatDayShort(latestDay.day)}</span>
              <div className="phone-flow-foot-actions">
                <button
                  type="button"
                  className="btn phone-flow-all-btn"
                  onClick={() => onOpenStock(symbol)}
                >
                  종목 보기
                </button>
                <button
                  type="button"
                  className="btn phone-flow-all-btn"
                  data-testid="flow-investors-show-all"
                  onClick={() => setViewMode("all")}
                >
                  전체 13주체 표
                </button>
              </div>
            </div>
          </>
        ) : (
          <div data-testid="flow-investors-table">
            <PhoneTable
              columns={tableColumns}
              rows={tableRows}
              getRowKey={(row) => row.day}
              density={density}
              sort={sort}
              onSortChange={setSort}
              caption={`${symbolName} 13주체 일별 순매수`}
              ariaLabel="13주체 투자자 순매수 표"
            />
          </div>
        )}
      </section>
    </div>
  );
}
