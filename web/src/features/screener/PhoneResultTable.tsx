import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { WATCH_COLUMN_LABEL } from "../../lib/watchlist";
import { formatMillionWonCompact, formatPrice } from "../../lib/format";
import { hasMinuteConditions, type ResultSort, type ResultSortKey, SCREENER_COLUMN_LABEL, type ScreenerExtraColumn } from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import { ClockIcon } from "../../ui/icons";
import { SymbolName } from "../list/listRow";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { RateTally, tallyRates } from "../phone-ui/RateTally";
import { PercentValue, PHONE_COLUMN_WIDTH, TableValue } from "../phone-ui/StockCells";
import { PHONE_DENSITY_HEIGHT } from "../phone-ui/types";
import { computeVirtualWindow } from "../phone-ui/VirtualList";
import { renderExtraContent } from "./resultCellHelpers";
import type { ResultTableDiff } from "./resultDiff";
import { activeScreenerColumns } from "./ScreenerColumnPicker";
import "../../styles/screener-live.css";
import "./phoneScreener.css";

export interface PhoneResultTableProps {
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly rows: readonly ScreenerRow[];
  readonly selected: SymbolCode | null;
  readonly fittedExtra?: readonly ScreenerExtraColumn[];
  readonly sort: ResultSort;
  readonly diff?: ResultTableDiff | null;
  readonly onPurgeExited?: () => void;
  readonly onSort: (sort: ResultSort) => void;
  readonly onSelect: (code: SymbolCode) => void;
}

const FIRST_PAINT_HEIGHT = 600;
const EXTRA_COLUMN_WIDTH = 88;
const NAME_MIN_WIDTH = 128;

export const PhoneResultTable = memo(function PhoneResultTable({
  screen,
  asOf,
  rows,
  selected,
  fittedExtra,
  sort,
  diff = null,
  onPurgeExited,
  onSort,
  onSelect,
}: PhoneResultTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = PHONE_DENSITY_HEIGHT.compact;
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const [viewport, setViewport] = useState({ top: 0, height: FIRST_PAINT_HEIGHT, width: 0 });

  const activeExtra = useMemo(
    () =>
      (fittedExtra ?? activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns)).filter(
        (column) => column !== "tradedMillionWon",
      ),
    [fittedExtra, screen.conditions, extraColumns, hiddenAutoColumns],
  );

  const measure = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = Math.floor(Math.max(0, scroller.scrollTop) / rowHeight) * rowHeight;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : FIRST_PAINT_HEIGHT;
    const width = scroller.clientWidth;
    setViewport((prev) => (prev.top === top && prev.height === height && prev.width === width ? prev : { top, height, width }));
  }, [rowHeight]);

  const hasRows = rows.length > 0;

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [measure, hasRows]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rowsHeight = rows.length * rowHeight;
    if (viewport.top < rowsHeight) return;
    scroller.scrollTop = Math.max(0, rowsHeight - viewport.height);
    measure();
  }, [rows.length, rowHeight, viewport.top, viewport.height, measure]);

  useEffect(() => {
    if (!selected) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rowEl = scroller.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(selected)}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ block: "center" });
      return;
    }
    const index = rows.findIndex((candidate) => candidate.symbol === selected);
    if (index >= 0) {
      scroller.scrollTop = Math.max(0, index * rowHeight - Math.floor(scroller.clientHeight / 2));
    }
  }, [selected, rows, rowHeight]);

  const nameWidth =
    viewport.width > 0
      ? Math.max(NAME_MIN_WIDTH, viewport.width - PHONE_COLUMN_WIDTH.price - PHONE_COLUMN_WIDTH.rate - PHONE_COLUMN_WIDTH.amount)
      : NAME_MIN_WIDTH;

  const matchedLabel = hasMinuteConditions(screen) ? "기준 봉" : "기준일";

  const columns = useMemo<readonly [PhoneTableColumn<ScreenerRow, ResultSortKey>, ...PhoneTableColumn<ScreenerRow, ResultSortKey>[]]>(
    () => [
      {
        key: "name",
        label: "종목",
        sortable: true,
        defaultSort: "asc",
        width: nameWidth,
        render: (row) => (
          <span className="phone-scr-name">
            <span data-symbol-name="">
              <SymbolName name={row.name} />
            </span>
            {diff?.entries.get(row.symbol)?.status.kind === "entered" && (
              <span data-new-badge className="scr-new-badge">
                신규
              </span>
            )}
            {row.latestBarDate !== asOf && (
              <span
                role="img"
                aria-label={`최신 일봉 ${row.latestBarDate.slice(5)}`}
                title={`최신 일봉 ${row.latestBarDate}`}
                className="inline-flex flex-none text-text-3"
              >
                <ClockIcon />
              </span>
            )}
          </span>
        ),
      },
      {
        key: "close",
        label: WATCH_COLUMN_LABEL.price,
        numeric: true,
        sortable: true,
        width: PHONE_COLUMN_WIDTH.price,
        render: (row) => <span className="font-[500] text-text">{formatPrice(row.close, false)}</span>,
      },
      {
        key: "changeRate",
        label: "등락률",
        numeric: true,
        sortable: true,
        width: PHONE_COLUMN_WIDTH.rate,
        render: (row) => <PercentValue value={row.changeRate} />,
      },
      {
        key: "tradedMillionWon",
        label: "거래대금",
        numeric: true,
        sortable: true,
        width: PHONE_COLUMN_WIDTH.amount,
        render: (row) => (
          <TableValue text={row.tradedMillionWon === undefined ? null : formatMillionWonCompact(row.tradedMillionWon)} />
        ),
      },
      ...activeExtra.map(
        (column): PhoneTableColumn<ScreenerRow, ResultSortKey> => ({
          key: column,
          label: column === "matchedDate" ? matchedLabel : SCREENER_COLUMN_LABEL[column],
          numeric: true,
          sortable: true,
          width: EXTRA_COLUMN_WIDTH,
          render: (row) => renderExtraContent(column, row, screen, asOf, false, { traded: 0, program: 0, whale: 0 }),
        }),
      ),
    ],
    [nameWidth, activeExtra, asOf, diff, screen, matchedLabel],
  );

  const range = computeVirtualWindow({
    totalCount: rows.length,
    rowHeight,
    scrollTop: viewport.top,
    viewportHeight: viewport.height,
  });

  const tally = useMemo(
    () => tallyRates(rows.filter((row) => diff?.entries.get(row.symbol)?.status.kind !== "exited").map((row) => row.changeRate)),
    [rows, diff],
  );

  const showExitedBar = Boolean(diff && diff.exitedCount > 0 && onPurgeExited);

  return (
    <div data-phone-screener-table="true" data-density="compact" className="phone-scr-result-wrap">
      {diff?.announcement !== undefined && (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {diff.announcement}
        </span>
      )}
      {showExitedBar && diff && onPurgeExited && (
        <div
          data-exited-bar
          className="scr-diff-bar flex items-center justify-between gap-2 px-3 py-1 text-row-sub text-text-2"
        >
          <span>이탈 {diff.exitedCount.toLocaleString("ko-KR")}종목</span>
          <button
            type="button"
            data-chart-control
            className="scr-purge-btn min-h-11 min-w-11 text-row-sub"
            onClick={onPurgeExited}
          >
            이탈 제외
          </button>
        </div>
      )}
      {hasRows && (
        <>
          <RateTally counts={tally} />
          <div ref={scrollRef} data-swipe-ignore="true" className="phone-scr-rows" onScroll={measure}>
            <PhoneTable
              density="compact"
              ariaLabel={`${screen.name} 결과`}
              columns={columns}
              rows={rows.slice(range.start, range.end)}
              getRowKey={(row) => row.symbol}
              rowData={(row) => ({ "data-code": row.symbol })}
              activeRowKey={selected}
              sort={{ key: sort.key, direction: sort.descending ? "desc" : "asc" }}
              onSortChange={(next) => onSort({ key: next.key, descending: next.direction === "desc" })}
              onRowClick={(row) => onSelect(row.symbol)}
              topSpacer={range.offsetY}
              bottomSpacer={Math.max(0, range.totalHeight - range.end * rowHeight)}
            />
          </div>
        </>
      )}
    </div>
  );
});
