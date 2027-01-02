import { useEffect, useState } from "react";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import type { EtfAccumulationStyle } from "../../api/generated/EtfAccumulationStyle";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { shownPriceOf } from "../../lib/expectedQuote";
import { sortByValue } from "../../lib/sortByValue";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { ChevronIcon } from "../../ui/icons";
import { useLiveQuote } from "../heatmap-page/useLiveQuote";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import {
  PHONE_MAX_QUOTE_SUBSCRIPTIONS,
  PhoneTable,
  type PhoneTableSort,
  Segmented,
  type SegmentedOption,
  StockRateCell,
} from "../phone-ui";
import { Badge } from "../ui/Badge";
import { Failure, Loading, Notice } from "./EtfStates";
import type { AccumulationCondition } from "./etfModel";
import {
  DEFAULT_ACCUMULATION_STATE,
  type AccumulationUrlState,
  type AccumulationWindowOption,
} from "./etfUrlState";
import { EtfName, RealChange, sortStateOf, tableSortOf } from "./PhoneEtfCells";
import { rowEdgeCount, rowEtfCount } from "./radarLayout";

const DIRECTION_CHOICES: readonly SegmentedOption<EtfAccumulationDirection>[] = [
  { value: "buy", label: "매수" },
  { value: "sell", label: "매도" },
];

const WINDOW_CHOICES: readonly SegmentedOption<AccumulationWindowOption>[] = [
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

const STYLE_CHOICES: readonly SegmentedOption<EtfAccumulationStyle>[] = [
  { value: "active", label: "액티브만" },
  { value: "all", label: "전체" },
];

interface DirectionCopy {
  readonly conditions: readonly { readonly value: AccumulationCondition; readonly label: string }[];
  readonly tableLabel: string;
  readonly edgeLabel: string;
  readonly nullChangeLabel: string;
  readonly loadingLabel: string;
  readonly failureWhat: string;
  readonly emptyTitle: string;
}

const DIRECTION_COPY: Readonly<Record<EtfAccumulationDirection, DirectionCopy>> = {
  buy: {
    conditions: [
      { value: "added", label: "신규 편입 포함" },
      { value: "aligned", label: "이평선 정배열" },
      { value: "multi", label: "3개+ 동시 매집" },
      { value: "surge", label: "비중 급증 +15%↑" },
    ],
    tableLabel: "여러 ETF가 함께 늘린 종목",
    edgeLabel: "신규",
    nullChangeLabel: "신규편입",
    loadingLabel: "동시 매집 종목을 불러오는 중입니다",
    failureWhat: "동시 매집",
    emptyTitle: "이 기간에 동시 매집 종목이 없습니다",
  },
  sell: {
    conditions: [
      { value: "added", label: "편출 포함" },
      { value: "aligned", label: "이평선 역배열" },
      { value: "multi", label: "3개+ 동시 매도" },
      { value: "surge", label: "비중 급감 −15%↓" },
    ],
    tableLabel: "여러 ETF가 함께 줄인 종목",
    edgeLabel: "편출",
    nullChangeLabel: "전량편출",
    loadingLabel: "동시 매도 종목을 불러오는 중입니다",
    failureWhat: "동시 매도",
    emptyTitle: "이 기간에 동시 매도 종목이 없습니다",
  },
};

type AccumulationColumnKey = "name" | "count" | "change" | "rate";

function LiveRate({ code }: { readonly code: SymbolCode }) {
  return <StockRateCell quote={useLiveQuote(code)} />;
}

function useLeasedQuotes(codes: readonly SymbolCode[]) {
  const key = codes.slice(0, PHONE_MAX_QUOTE_SUBSCRIPTIONS).join(",");
  useEffect(() => {
    if (key === "") return;
    return quoteBook.lease(key.split(","));
  }, [key]);
}

export interface PhoneAccumulationViewProps {
  readonly state: AccumulationUrlState;
  readonly direction: EtfAccumulationDirection;
  readonly windowOption: AccumulationWindowOption;
  readonly style: EtfAccumulationStyle;
  readonly conditions: ReadonlySet<AccumulationCondition>;
  readonly hasNonDefault: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly collectedDays: number;
  readonly totalRows: number;
  readonly visibleTableRows: readonly EtfAccumulationRow[];
  readonly tableQuery: string;
  readonly onTableQueryChange: (next: string) => void;
  readonly onToggleCondition: (key: AccumulationCondition, pressed: boolean) => void;
  readonly onChange: (next: AccumulationUrlState) => void;
  readonly onOpenReverse: (stockCode: string) => void;
}

export function PhoneAccumulationView({
  state,
  direction,
  windowOption,
  style,
  conditions,
  hasNonDefault,
  isPending,
  isError,
  onRetry,
  fromDate,
  toDate,
  collectedDays,
  totalRows,
  visibleTableRows,
  tableQuery,
  onTableQueryChange,
  onToggleCondition,
  onChange,
  onOpenReverse,
}: PhoneAccumulationViewProps) {
  const copy = DIRECTION_COPY[direction];
  const [sheetOpen, setSheetOpen] = useState(false);
  const sort = tableSortOf<AccumulationColumnKey>(state.order);

  const sortValue = (row: EtfAccumulationRow, key: AccumulationColumnKey): number | string | null => {
    if (key === "name") return row.name;
    if (key === "count") return rowEtfCount(row, direction);
    if (key === "change") return row.medianRealChange;
    return shownPriceOf(liveQuoteOf(quoteBook.get(row.code))).changeRate;
  };
  const rows =
    sort === null ? visibleTableRows : sortByValue(visibleTableRows, sort.direction, (row) => sortValue(row, sort.key));
  useLeasedQuotes(rows.map((row) => row.code));

  const shownSort: PhoneTableSort<AccumulationColumnKey> = sort ?? { key: "count", direction: "desc" };
  const styleLabel = STYLE_CHOICES.find((option) => option.value === style)?.label;
  const conditionSummary = conditions.size > 0 ? ` · 조건 ${conditions.size}` : "";

  return (
    <>
      <div className="phone-etf-filter-bar">
        <Segmented
          label="매수·매도"
          options={DIRECTION_CHOICES}
          value={direction}
          onChange={(next) => {
            if (next === direction) return;
            onChange({ ...state, direction: next, filters: [], selected: null, zoom: "all" });
          }}
        />
        <button
          type="button"
          className="phone-etf-chip-btn"
          aria-haspopup="dialog"
          data-testid="phone-etf-accumulation-filter"
          onClick={() => setSheetOpen(true)}
        >
          <span>
            {windowOption}일 · {styleLabel}
            {conditionSummary}
          </span>
          <ChevronIcon size={14} />
        </button>
      </div>

      {isPending ? (
        <Loading label={copy.loadingLabel} />
      ) : isError ? (
        <Failure what={copy.failureWhat} retry={onRetry} />
      ) : fromDate === null || toDate === null ? (
        <Notice title="자료가 2일 이상 쌓이면 집계됩니다">
          {collectedDays === 0 ? "아직 받은 날짜가 없습니다" : `현재 쌓인 날 ${collectedDays}일`}
        </Notice>
      ) : totalRows === 0 ? (
        <Notice title={copy.emptyTitle}>기간이나 대상 ETF 조건을 바꿔 보세요</Notice>
      ) : (
        <section className="phone-etf-section" aria-label={copy.tableLabel}>
          <input
            type="search"
            className="phone-etf-search-input"
            aria-label="종목 검색"
            placeholder="종목명·코드 검색"
            value={tableQuery}
            onChange={(event) => onTableQueryChange(event.target.value)}
          />
          <PhoneTable<EtfAccumulationRow, AccumulationColumnKey>
            flow
            density="compact"
            className="phone-etf-table"
            ariaLabel={copy.tableLabel}
            emptyTitle="선택한 조건에 맞는 종목이 없습니다"
            rows={rows}
            getRowKey={(row) => row.code}
            rowData={(row) => ({ "data-code": row.code })}
            sort={shownSort}
            onSortChange={(next) => onChange({ ...state, order: sortStateOf(next) })}
            onRowClick={(row) => onOpenReverse(row.code)}
            columns={[
              {
                key: "name",
                label: "종목",
                sortable: true,
                defaultSort: "asc",
                render: (row) => {
                  const edge = rowEdgeCount(row, direction);
                  return (
                    <>
                      <EtfName name={row.name} action="담은 ETF 보기" />
                      {edge > 0 && (
                        <Badge tone={direction === "buy" ? "accent" : "warning"}>
                          {copy.edgeLabel} {edge}
                        </Badge>
                      )}
                    </>
                  );
                },
              },
              { key: "count", label: "ETF 수", numeric: true, sortable: true, width: 60, render: (row) => rowEtfCount(row, direction) },
              {
                key: "change",
                label: "수량 변화",
                numeric: true,
                sortable: true,
                width: 78,
                render: (row) =>
                  row.medianRealChange === null ? (
                    <span className="etf-muted">{copy.nullChangeLabel}</span>
                  ) : (
                    <RealChange value={row.medianRealChange} />
                  ),
              },
              { key: "rate", label: "등락률", numeric: true, sortable: true, width: 84, render: (row) => <LiveRate code={row.code} /> },
            ]}
          />
        </section>
      )}

      <PhoneBottomSheet
        open={sheetOpen}
        ariaLabel="함께 산 종목 조건"
        title="함께 산 종목 조건"
        testId="phone-etf-accumulation-sheet"
        onClose={() => setSheetOpen(false)}
      >
        <div className="phone-etf-sheet-group">
          <span className="phone-etf-sheet-label">기간</span>
          <Segmented
            label="기간"
            options={WINDOW_CHOICES}
            value={windowOption}
            onChange={(next) => onChange({ ...state, window: next, selected: null })}
          />
          <span className="phone-etf-sheet-label">대상 ETF</span>
          <Segmented
            label="대상 ETF"
            options={STYLE_CHOICES}
            value={style}
            onChange={(next) => onChange({ ...state, scope: next, selected: null })}
          />
          <span className="phone-etf-sheet-label">조건</span>
          {copy.conditions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="phone-etf-sheet-item"
              aria-pressed={conditions.has(option.value)}
              onClick={() => onToggleCondition(option.value, !conditions.has(option.value))}
            >
              <span>{option.label}</span>
            </button>
          ))}
          {hasNonDefault && (
            <button type="button" className="phone-etf-btn" onClick={() => onChange(DEFAULT_ACCUMULATION_STATE)}>
              초기화
            </button>
          )}
        </div>
      </PhoneBottomSheet>
    </>
  );
}
