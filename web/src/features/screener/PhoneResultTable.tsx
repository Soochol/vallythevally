import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ResultSort, ScreenerExtraColumn } from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import { ClockIcon } from "../../ui/icons";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneStockRow } from "../phone-ui/PhoneStockRow";
import { PHONE_DENSITY_HEIGHT } from "../phone-ui/types";
import { VirtualList } from "../phone-ui/VirtualList";
import { formatScreenerRowSubtext } from "./phoneScreenerModel";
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

export const PhoneResultTable = memo(function PhoneResultTable({
  screen,
  asOf,
  rows,
  selected,
  fittedExtra,
  diff = null,
  onPurgeExited,
  onSelect,
}: PhoneResultTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const phoneDensity = usePhoneShellStore((s) => s.density);
  const phoneRowHeight = PHONE_DENSITY_HEIGHT[phoneDensity];
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);

  const activeExtra = useMemo(
    () => fittedExtra ?? activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns),
    [fittedExtra, screen.conditions, extraColumns, hiddenAutoColumns],
  );

  useEffect(() => {
    if (!selected) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rowEl = scroller.querySelector<HTMLElement>(`button[data-row="${CSS.escape(selected)}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ block: "center" });
      return;
    }
    const index = rows.findIndex((candidate) => candidate.symbol === selected);
    if (index >= 0) {
      scroller.scrollTop = Math.max(0, index * phoneRowHeight - Math.floor(scroller.clientHeight / 2));
    }
  }, [selected, rows, phoneRowHeight]);

  const getKey = useCallback((row: ScreenerRow) => row.symbol, []);

  const renderRow = useCallback(
    (row: ScreenerRow) => {
      const tracked = diff?.entries.get(row.symbol);
      const showNewBadge = tracked?.status.kind === "entered";
      const isStaleBar = row.latestBarDate !== asOf;
      const badges =
        showNewBadge || isStaleBar ? (
          <>
            {showNewBadge && (
              <span data-new-badge className="scr-new-badge">
                신규
              </span>
            )}
            {isStaleBar && (
              <span
                role="img"
                aria-label={`최신 일봉 ${row.latestBarDate.slice(5)}`}
                title={`최신 일봉 ${row.latestBarDate}`}
                className="inline-flex text-text-3"
              >
                <ClockIcon />
              </span>
            )}
          </>
        ) : undefined;
      return (
        <PhoneStockRow
          code={row.symbol}
          name={row.name}
          saved={{ price: row.close, changeRate: row.changeRate }}
          candle={null}
          subText={formatScreenerRowSubtext(row, screen, activeExtra, asOf)}
          badges={badges}
          data-row={row.symbol}
          data-active={selected === row.symbol ? "true" : undefined}
          aria-current={selected === row.symbol ? "true" : undefined}
          className="phone-scr-row"
          onClick={() => onSelect(row.symbol)}
        />
      );
    },
    [activeExtra, asOf, diff, onSelect, screen, selected],
  );

  const showExitedBar = Boolean(diff && diff.exitedCount > 0 && onPurgeExited);

  return (
    <div
      data-phone-screener-table="true"
      data-density={phoneDensity}
      className="phone-scr-result-wrap"
    >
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
      <VirtualList
        items={rows}
        rowHeight={phoneRowHeight}
        getKey={getKey}
        renderRow={renderRow}
        scrollRef={scrollRef}
        ariaLabel={`${screen.name} 결과`}
        empty={null}
        className="phone-scr-vlist"
      />
    </div>
  );
});
