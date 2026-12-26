import { isExpectedQuote } from "../../lib/expectedQuote";
import { memo, type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import {
  direction,
  formatChange,
  formatMillionWonCompact,
  formatPercent,
  formatPrice,
  formatSignedMillionWonCompact,
  formatVolume,
} from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { isMicroWatchColumn, WATCH_COLUMN_LABEL, type WatchColumn } from "../../lib/watchlist";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { useWatchMicro } from "../../stores/watchMicro";
import { useWatchQuote } from "../../stores/watchQuote";
import { DIRECTION_TEXT, PriceText, RateBadge, SymbolName } from "../list/listRow";
import type { PhoneStockContext } from "../phone-shell";
import { ExpectedMark, type PhoneDensity, PhoneTable, type PhoneTableColumn, type PhoneTableSort } from "../phone-ui";
import { useOpeningQuote } from "../watch/useOpeningQuote";
import { WATCH_FIRST_PAINT_HEIGHT } from "../watch/watchVirtual";
import { type PhoneWatchSortState, tableTintStrength } from "./model";

type TableSortKey = "name" | WatchColumn;

const TABLE_COLUMNS_ORDER: readonly WatchColumn[] = [
  "price",
  "changeRate",
  "tradedValue",
  "program",
  "whale",
  "change",
  "volume",
];

const PRICE_COLUMNS: ReadonlySet<WatchColumn> = new Set(["price", "changeRate", "change"]);

const MISSING = <span aria-hidden="true">—</span>;

const TableSymbolCell = memo(function TableSymbolCell({ code }: { readonly code: SymbolCode }) {
  const info = useSymbolInfo(code).data;
  const rate = useOpeningQuote(code, useWatchQuote(code).quote).priced?.changeRate;
  const strength = rate === undefined ? 0 : tableTintStrength(rate);
  return (
    <>
      {rate !== undefined && strength > 0 && (
        <span aria-hidden="true" className="phone-watch-table-tint" data-direction={direction(rate)} style={{ opacity: strength }} />
      )}
      <span className="phone-watch-table-name" data-symbol-name="">
        <SymbolName name={info?.name ?? code} />
      </span>
    </>
  );
});

const TableMetricCell = memo(function TableMetricCell({
  code,
  column,
}: {
  readonly code: SymbolCode;
  readonly column: WatchColumn;
}) {
  const { priced: quote, awaitsPrice, awaitsTrade } = useOpeningQuote(code, useWatchQuote(code).quote);
  const micro = useWatchMicro(code, isMicroWatchColumn(column));
  const isIndex = isIndexCode(code);
  const rowDir = quote && Number.isFinite(quote.change) ? direction(quote.change) : "flat";
  if (PRICE_COLUMNS.has(column) ? awaitsPrice : awaitsTrade) return null;

  switch (column) {
    case "price":
      return (
        <PriceText>
          {quote && Number.isFinite(quote.price) ? formatPrice(quote.price, isIndex) : MISSING}
          {isExpectedQuote(quote) && <ExpectedMark />}
        </PriceText>
      );
    case "changeRate":
      if (!quote || !Number.isFinite(quote.changeRate)) return <span className="text-text-3">{MISSING}</span>;
      return <RateBadge direction={rowDir}>{formatPercent(quote.changeRate)}</RateBadge>;
    case "change":
      if (!quote || !Number.isFinite(quote.change)) return <span className="text-text-3">{MISSING}</span>;
      return <span className={`font-[600] ${DIRECTION_TEXT[rowDir]}`}>{formatChange(quote.change, isIndex)}</span>;
    case "tradedValue":
      if (quote?.tradedMillionWon === undefined || !Number.isFinite(quote.tradedMillionWon)) {
        return <span className="text-text-3">{MISSING}</span>;
      }
      return <span className="text-text-2">{formatMillionWonCompact(quote.tradedMillionWon)}</span>;
    case "volume":
      if (!quote || !Number.isFinite(quote.volume)) return <span className="text-text-3">{MISSING}</span>;
      return <span className="text-text-2">{formatVolume(quote.volume)}</span>;
    case "program": {
      const value = micro.programNetMillionWon;
      if (value === undefined || !Number.isFinite(value)) return <span className="text-text-3">{MISSING}</span>;
      return <span className={`font-[500] ${DIRECTION_TEXT[direction(value)]}`}>{formatSignedMillionWonCompact(value)}</span>;
    }
    case "whale": {
      const value = micro.whaleNetMillionWon;
      if (value === undefined || !Number.isFinite(value)) return <span className="text-text-3">{MISSING}</span>;
      return <span className={`font-[500] ${DIRECTION_TEXT[direction(value)]}`}>{formatSignedMillionWonCompact(value)}</span>;
    }
  }
});

export interface PhoneWatchTableViewProps {
  readonly rows: readonly SymbolCode[];
  readonly allSymbols: readonly SymbolCode[];
  readonly density: PhoneDensity;
  readonly activeSymbol: string;
  readonly sort: PhoneWatchSortState;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onScrollMetrics: (scrollTop: number, viewportHeight: number) => void;
  readonly onSortChange: (next: PhoneWatchSortState) => void;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
}

export function PhoneWatchTableView({
  rows,
  allSymbols,
  density,
  activeSymbol,
  sort,
  paddingTop,
  paddingBottom,
  scrollRef,
  onScrollMetrics,
  onSortChange,
  onOpenStock,
}: PhoneWatchTableViewProps) {
  const watchColumns = useUiStore((s) => s.prefs.watchColumns);
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);

  const handleTableScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      setWrapEl(node);
    },
    [scrollRef],
  );

  useEffect(() => {
    if (!wrapEl) return;

    const sync = () => {
      onScrollMetrics(
        Math.max(0, wrapEl.scrollTop),
        wrapEl.clientHeight > 0 ? wrapEl.clientHeight : WATCH_FIRST_PAINT_HEIGHT,
      );
    };
    sync();
    wrapEl.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    observer?.observe(wrapEl);
    return () => {
      wrapEl.removeEventListener("scroll", sync);
      observer?.disconnect();
    };
  }, [wrapEl, onScrollMetrics]);

  const columns = useMemo<readonly [PhoneTableColumn<SymbolCode, TableSortKey>, ...PhoneTableColumn<SymbolCode, TableSortKey>[]]>(
    () => [
      {
        key: "name",
        label: "종목",
        align: "left",
        sortable: true,
        defaultSort: "asc",
        render: (code) => <TableSymbolCell code={code} />,
      },
      ...TABLE_COLUMNS_ORDER.filter((col) => watchColumns.includes(col)).map(
        (col): PhoneTableColumn<SymbolCode, TableSortKey> => ({
          key: col,
          label: WATCH_COLUMN_LABEL[col],
          align: "right",
          numeric: true,
          sortable: true,
          defaultSort: "desc",
          render: (code) => <TableMetricCell code={code} column={col} />,
        }),
      ),
    ],
    [watchColumns],
  );

  const tableSort: PhoneTableSort<TableSortKey> | null =
    sort.key === "manual" ? null : { key: sort.key, direction: sort.direction };

  const handleRowClick = (code: SymbolCode) => {
    const quote = tradedQuoteOf(quoteBook.get(code));
    onOpenStock(code, {
      context: {
        listSymbols: allSymbols,
        previewPrice: quote?.price,
        previewChangeRate: quote?.changeRate,
      },
    });
  };

  return (
    <div className="phone-watch-table-host">
      <PhoneTable
        columns={columns}
        rows={rows}
        getRowKey={(code) => code}
        density={density}
        sort={tableSort}
        onSortChange={(next) => onSortChange({ key: next.key, direction: next.direction })}
        onRowClick={handleRowClick}
        activeRowKey={activeSymbol}
        ariaLabel="관심종목 시세 표"
        emptyTitle="표시할 종목이 없습니다"
        className="phone-table-wrap-fill"
        scrollRef={handleTableScrollRef}
        topSpacer={paddingTop}
        bottomSpacer={paddingBottom}
      />
    </div>
  );
}
