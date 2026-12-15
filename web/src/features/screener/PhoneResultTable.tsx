import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import {
  hasMinuteConditions,
  type ResultSort,
  type ResultSortKey,
  SCREENER_COLUMN_LABEL,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { WATCH_COLUMN_LABEL } from "../../lib/watchlist";
import { useScreenerStore } from "../../stores/screener";
import { useWatchQuote } from "../../stores/watchQuote";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { PHONE_DENSITY_HEIGHT, PHONE_VIRTUAL_MAX_ROWS, PHONE_VIRTUAL_OVERSCAN } from "../phone-ui/types";
import { computeVirtualWindow } from "../phone-ui/VirtualList";
import { sameSymbols } from "../watch/watchVirtual";
import { useWindowVisible } from "../workspace/windowVisibility";
import {
  type ColumnMaxes,
  computeColumnMaxes,
  renderExtraContent,
  renderNameContent,
  renderPriceContent,
  renderRateContent,
  withLiveScreenerQuote,
} from "./resultCellHelpers";
import type { ResultTableDiff } from "./resultDiff";
import { activeScreenerColumns } from "./ScreenerColumnPicker";
import { useScreenerWindowLease } from "./screenerLease";
import "../../styles/screener-live.css";

const FIRST_PAINT_HEIGHT = 640;

const LivePhonePriceCell = memo(function LivePhonePriceCell({
  row,
  asOf,
  collectionCompletedAt,
}: {
  readonly row: ScreenerRow;
  readonly asOf: ScreenerResult["asOf"];
  readonly collectionCompletedAt: ScreenerResult["collectionCompletedAt"] | undefined;
}) {
  const { quote } = useWatchQuote(row.symbol);
  return renderPriceContent(withLiveScreenerQuote(row, quote, collectionCompletedAt), asOf);
});

const LivePhoneRateCell = memo(function LivePhoneRateCell({
  row,
  collectionCompletedAt,
}: {
  readonly row: ScreenerRow;
  readonly collectionCompletedAt: ScreenerResult["collectionCompletedAt"] | undefined;
}) {
  const { quote } = useWatchQuote(row.symbol);
  return renderRateContent(withLiveScreenerQuote(row, quote, collectionCompletedAt));
});

const LivePhoneTradedCell = memo(function LivePhoneTradedCell({
  row,
  screen,
  asOf,
  collectionCompletedAt,
  showBars,
  maxes,
}: {
  readonly row: ScreenerRow;
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly collectionCompletedAt: ScreenerResult["collectionCompletedAt"] | undefined;
  readonly showBars: boolean;
  readonly maxes: ColumnMaxes;
}) {
  const { quote } = useWatchQuote(row.symbol);
  return renderExtraContent("tradedMillionWon", withLiveScreenerQuote(row, quote, collectionCompletedAt), screen, asOf, showBars, maxes, true);
});

export interface PhoneResultTableProps {
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly collectionCompletedAt?: ScreenerResult["collectionCompletedAt"];
  readonly rows: readonly ScreenerRow[];
  readonly selected: SymbolCode | null;
  readonly fittedExtra?: readonly ScreenerExtraColumn[];
  readonly sort: ResultSort;
  readonly diff?: ResultTableDiff | null;
  readonly onPurgeExited?: () => void;
  readonly onSort: (sort: ResultSort) => void;
  readonly onSelect: (code: SymbolCode) => void;
}

export const PhoneResultTable = memo(function PhoneResultTable({
  screen,
  asOf,
  collectionCompletedAt,
  rows,
  selected,
  fittedExtra,
  sort,
  diff = null,
  onPurgeExited,
  onSort,
  onSelect,
}: PhoneResultTableProps) {
  const [tableWrapEl, setTableWrapEl] = useState<HTMLDivElement | null>(null);
  const phoneDensity = usePhoneShellStore((s) => s.density);
  const phoneRowHeight = PHONE_DENSITY_HEIGHT[phoneDensity];
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const showBars = useScreenerStore((s) => s.showBars);
  const [viewport, setViewport] = useState(() => ({
    top: 0,
    height: FIRST_PAINT_HEIGHT,
    rowHeight: phoneRowHeight,
  }));

  const scroller = tableWrapEl;

  const measureViewport = useCallback(() => {
    if (!scroller) {
      setViewport((prev) => (prev.rowHeight === phoneRowHeight ? prev : { ...prev, rowHeight: phoneRowHeight }));
      return;
    }
    const top = Math.floor(Math.max(0, scroller.scrollTop) / phoneRowHeight) * phoneRowHeight;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : FIRST_PAINT_HEIGHT;
    setViewport((prev) =>
      prev.top === top && prev.height === height && prev.rowHeight === phoneRowHeight
        ? prev
        : { top, height, rowHeight: phoneRowHeight },
    );
  }, [phoneRowHeight, scroller]);

  useLayoutEffect(() => {
    measureViewport();
    if (!scroller) return;
    scroller.addEventListener("scroll", measureViewport, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureViewport) : null;
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", measureViewport);
      observer?.disconnect();
    };
  }, [measureViewport, scroller]);

  const maxTop = Math.max(0, rows.length * phoneRowHeight - viewport.height);
  const clampedTop = Math.min(viewport.top, maxTop);

  useLayoutEffect(() => {
    if (scroller && scroller.scrollTop > 0) {
      const maxDomScroll =
        scroller.scrollHeight > 0 ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : maxTop;
      if (scroller.scrollTop > maxDomScroll) {
        scroller.scrollTop = maxDomScroll;
      }
    }
    setViewport((prev) => {
      const nextTop = Math.min(prev.top, maxTop);
      return nextTop === prev.top ? prev : { ...prev, top: nextTop };
    });
  }, [maxTop, scroller]);

  useEffect(() => {
    if (!selected) return;
    if (!scroller) return;
    const row = scroller.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(selected)}"]`);
    if (row) {
      row.scrollIntoView({ block: "center" });
      return;
    }
    const index = rows.findIndex((candidate) => candidate.symbol === selected);
    if (index >= 0) {
      scroller.scrollTop = Math.max(0, index * viewport.rowHeight - Math.floor(scroller.clientHeight / 2));
      measureViewport();
    }
  }, [selected, scroller, rows, viewport.rowHeight, measureViewport]);

  const activeExtra = useMemo(
    () => fittedExtra ?? activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns),
    [fittedExtra, screen.conditions, extraColumns, hiddenAutoColumns],
  );
  const isMinuteResult = useMemo(
    () => hasMinuteConditions(screen) || rows.some((row) => row.matchedAt !== undefined),
    [screen, rows],
  );
  const maxes = useMemo(() => computeColumnMaxes(rows), [rows]);

  const phoneColumns = useMemo<
    readonly [PhoneTableColumn<ScreenerRow, ResultSortKey>, ...PhoneTableColumn<ScreenerRow, ResultSortKey>[]]
  >(() => {
    const nameCol: PhoneTableColumn<ScreenerRow, ResultSortKey> = {
      key: "name",
      label: "종목",
      align: "left",
      sortable: true,
      defaultSort: "asc",
      render: (row) => {
        const tracked = diff?.entries.get(row.symbol);
        const showNewBadge = tracked?.status.kind === "entered" && (diff?.showNewBadge ?? true);
        return renderNameContent(row, showNewBadge);
      },
    };
    const priceCol: PhoneTableColumn<ScreenerRow, ResultSortKey> = {
      key: "close",
      label: WATCH_COLUMN_LABEL.price,
      align: "right",
      numeric: true,
      sortable: true,
      render: (row) => <LivePhonePriceCell row={row} asOf={asOf} collectionCompletedAt={collectionCompletedAt} />,
    };
    const rateCol: PhoneTableColumn<ScreenerRow, ResultSortKey> = {
      key: "changeRate",
      label: "등락률",
      align: "right",
      numeric: true,
      sortable: true,
      render: (row) => <LivePhoneRateCell row={row} collectionCompletedAt={collectionCompletedAt} />,
    };
    const extraCols: PhoneTableColumn<ScreenerRow, ResultSortKey>[] = activeExtra.map((col) => ({
      key: col,
      label: col === "matchedDate" && isMinuteResult ? "기준 봉" : SCREENER_COLUMN_LABEL[col],
      align: "right",
      numeric: true,
      sortable: true,
      render: (row) =>
        col === "tradedMillionWon" ? (
          <LivePhoneTradedCell
            row={row}
            screen={screen}
            asOf={asOf}
            collectionCompletedAt={collectionCompletedAt}
            showBars={showBars}
            maxes={maxes}
          />
        ) : (
          renderExtraContent(col, row, screen, asOf, showBars, maxes, true)
        ),
    }));
    return [nameCol, priceCol, rateCol, ...extraCols];
  }, [activeExtra, asOf, collectionCompletedAt, diff, isMinuteResult, maxes, screen, showBars]);

  const showExitedBar = Boolean(diff && diff.exitedCount > 0 && onPurgeExited);
  const windowRange = computeVirtualWindow({
    totalCount: rows.length,
    rowHeight: phoneRowHeight,
    scrollTop: clampedTop,
    viewportHeight: viewport.height,
    overscan: PHONE_VIRTUAL_OVERSCAN,
    maxRows: PHONE_VIRTUAL_MAX_ROWS,
  });
  const topSpacer = windowRange.offsetY;
  const bottomSpacer = Math.max(0, rows.length - windowRange.end) * phoneRowHeight;
  const visibleRows = rows.slice(windowRange.start, windowRange.end);

  const rawLeased = useMemo(
    () => rows.slice(windowRange.visibleStart, windowRange.visibleEnd).map((row) => row.symbol),
    [rows, windowRange.visibleStart, windowRange.visibleEnd],
  );
  const stableLeasedRef = useRef<readonly SymbolCode[]>(rawLeased);
  if (!sameSymbols(stableLeasedRef.current, rawLeased)) {
    stableLeasedRef.current = rawLeased;
  }
  const leasedSymbols = stableLeasedRef.current;
  const windowVisible = useWindowVisible();
  useScreenerWindowLease(windowVisible && leasedSymbols.length > 0, leasedSymbols);

  return (
    <div data-phone-screener-table="true" className="flex min-h-0 flex-1 flex-col">
      {diff?.announcement !== undefined && (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {diff.announcement}
        </span>
      )}
      {showExitedBar && diff && onPurgeExited && (
        <div data-exited-bar className="scr-diff-bar flex items-center justify-between gap-2 px-3 py-1 text-row-sub text-text-2">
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
      <PhoneTable
        columns={phoneColumns}
        rows={visibleRows}
        getRowKey={(row) => row.symbol}
        density={phoneDensity}
        sort={{ key: sort.key, direction: sort.descending ? "desc" : "asc" }}
        onSortChange={(next) => onSort({ key: next.key, descending: next.direction === "desc" })}
        onRowClick={(row) => onSelect(row.symbol)}
        activeRowKey={selected}
        ariaLabel={`${screen.name} 결과`}
        className="phone-table-wrap-fill"
        scrollRef={setTableWrapEl}
        topSpacer={topSpacer}
        bottomSpacer={bottomSpacer}
      />
    </div>
  );
});
