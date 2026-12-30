import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import type { WindowId } from "../../layout/kinds";
import type { Hold } from "../../lib/customCondition";
import { direction, formatMillionWonCompact, formatPercent, formatPrice } from "../../lib/format";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { EXCLUDE_LABEL, excludedInOrder } from "../../lib/screener";
import { densitySpec, listRowHeightPx, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import { type PastRun, pastShownOf, screenKey } from "../../stores/screener";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useDensity } from "../../stores/ui";
import { PenIcon, SpinnerIcon } from "../../ui/icons";
import {
  LIST_COLUMN_GAP,
  LIST_MARK_WIDTH,
  LIST_PAIR_ROW_HEIGHT,
  LIST_PRICE_WIDTH,
  listRowFill,
  PairCell,
  PriceText,
  SignedText,
  SymbolName,
} from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import { type SymbolRowMenuOf, useSymbolRowMenu } from "../watch/SymbolRowMenu";
import { visibleRowRange } from "../order/priceRange";
import { TableHead } from "../ui/ColHead";
import { MATCHED_LABEL, matchedColumnPx, matchedConditionTotal, MatchedConditions } from "./MatchedConditions";
import { OverlayScrollbar } from "../ui/OverlayScrollbar";
import { screenerBaseWidth } from "./ScreenerColumnPicker";
import { HoldPanel, holdReplacesResult, RetryButton, StatePanel } from "./ScreenerStatusBands";
import {
  PAST_STATUS_EXCLUDE_NOTE,
  type PastBlock,
  pastRowKey,
} from "./pastEligibility";

const CELL_AFTER_FIRST = "pl-2";
const DAY_COLUMN_WIDTH = 64;
const OTHER_YEAR_DAY_COLUMN_WIDTH = 86;
const COL_COUNT = 4;
const PHONE_ROW_HEIGHT = 48;
const FIRST_PAINT_HEIGHT = 600;
const VIRTUAL_OVERSCAN = 12;
const count = (n: number) => n.toLocaleString("ko-KR");

export interface PastKeyboardFocusRequest {
  readonly key: string;
  readonly seq: number;
}

function blockKey(block: PastBlock): string {
  return block.target.kind === "exclude" ? `ex:${block.target.exclude}` : `cond:${block.target.index}`;
}

export function PastBlockBand({ blocks, onEdit }: { readonly blocks: readonly PastBlock[]; readonly onEdit: () => void }) {
  if (blocks.length === 0) return null;
  return (
    <section aria-label="과거 실행 불가" role="alert" className="flex-none border-b border-line-subtle bg-surface px-3 py-3">
      <div className="flex items-center gap-2">
        <span className="conn-dot flex-none" data-tone="red" />
        <span className="min-w-0 flex-1 text-s font-[500] text-danger">과거 실행에서 쓸 수 없는 조건이 있습니다</span>
        <button type="button" className="btn btn-sm flex-none phone:h-11 phone:min-w-11" onClick={onEdit}>조건 고치기</button>
      </div>
      <ul className="mt-2 space-y-1 text-xs text-text-2">
        {blocks.map((block) => (
          <li key={blockKey(block)}>
            <span className="font-[500] text-text">{block.label}</span>
            <span className="text-text-3"> · {block.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface PastResultRowProps {
  readonly windowId: WindowId | null;
  readonly row: ScreenerHistoryRow;
  readonly active: boolean;
  readonly desktop: boolean;
  readonly referenceYear: string;
  readonly matchedTotal: number;
  readonly dayInName: boolean;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
  readonly rowMenuOf: SymbolRowMenuOf;
}

const PastResultRow = memo(function PastResultRow({
  windowId,
  row,
  active,
  desktop,
  referenceYear,
  matchedTotal,
  dayInName,
  onSelect,
  rowMenuOf,
}: PastResultRowProps) {
  const rowKey = pastRowKey(row);
  const shortDay = row.day.slice(0, 4) === referenceYear ? row.day.slice(5) : row.day;
  return (
    <tr
      data-code={row.symbol}
      data-day={row.day}
      data-row-key={rowKey}
      data-active={active || undefined}
      data-selected={active ? "true" : undefined}
      aria-selected={active}
      {...(desktop ? symbolDragProps({ code: row.symbol, name: row.name, sourceWindow: windowId }) : {})}
      {...rowMenuOf({ code: row.symbol, name: row.name })}
      onClick={() => onSelect(row)}
      className={`${LIST_PAIR_ROW_HEIGHT} scroll-mt-7 cursor-pointer phone:h-12 ${listRowFill(active)}`}
    >
      <td className="pl-[var(--win-pad-x)]"><SymbolMark code={row.symbol} name={row.name} /></td>
      <td className={CELL_AFTER_FIRST}>
        <PairCell
          top={(
            <button
              type="button"
              data-chart-control
              data-result-row
              aria-current={active || undefined}
              className="block w-full min-w-0 text-left"
            >
              <span className="flex min-w-0 items-center gap-1">
                <SymbolName name={row.name} code={row.symbol} />
              </span>
            </button>
          )}
          bottom={dayInName ? (
            <span data-cell="day" title={row.day} className="flex-none">
              <span className="sr-only">매칭일 </span>
              {shortDay === row.day ? row.day.slice(2) : shortDay}
            </span>
          ) : (
            <span data-cell="tradedMillionWon">
              {row.tradedMillionWon === undefined ? "—" : formatMillionWonCompact(row.tradedMillionWon)}
            </span>
          )}
        />
      </td>
      {!dayInName && (
        <td data-cell="day" title={row.day} className={`${CELL_AFTER_FIRST} truncate text-right text-row text-text-3`}>
          {shortDay}
        </td>
      )}
      <td className={`${CELL_AFTER_FIRST} ${matchedTotal === 0 ? "pr-[var(--win-pad-x)]" : ""}`}>
        <PairCell
          align="end"
          top={(
            <span data-cell="close">
              <PriceText>{formatPrice(row.close, false)}</PriceText>
            </span>
          )}
          bottom={(
            <span data-cell="changeRate">
              {row.changeRate === null
                ? <span className="text-text-3">—</span>
                : <SignedText direction={direction(row.changeRate)}>{formatPercent(row.changeRate)}</SignedText>}
            </span>
          )}
        />
      </td>
      {matchedTotal > 0 && (
        <td data-cell="matchedConditions" className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)] text-right`}>
          <MatchedConditions total={matchedTotal} matched={row.matchedConditions} />
        </td>
      )}
    </tr>
  );
});

interface PastResultTableProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly result: ScreenerHistoryResult;
  readonly rows: readonly ScreenerHistoryRow[];
  readonly matchedTotal: number;
  readonly selectedKey: string | null;
  readonly keyboardFocus: PastKeyboardFocusRequest | null;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

export const PastResultTable = memo(function PastResultTable({
  windowId,
  screen,
  result,
  rows,
  matchedTotal,
  selectedKey,
  keyboardFocus,
  onSelect,
}: PastResultTableProps) {
  const table = useRef<HTMLTableElement>(null);
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(table);
  const handledSeq = useRef(keyboardFocus?.seq ?? 0);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const density = useDensity();
  const desktopRowHeight = listRowHeightPx(density) + PAIR_ROW_EXTRA_PX;
  const edgePx = densitySpec(density).winPadXPx;
  const referenceYear = result.to.slice(0, 4);
  const hasOtherYear = useMemo(
    () => rows.some((row) => row.day.slice(0, 4) !== referenceYear),
    [rows, referenceYear],
  );
  const dayColumnWidth = hasOtherYear ? OTHER_YEAR_DAY_COLUMN_WIDTH : DAY_COLUMN_WIDTH;

  const [viewport, setViewport] = useState(() => ({
    top: 0,
    height: FIRST_PAINT_HEIGHT,
    rowHeight: desktop ? desktopRowHeight : PHONE_ROW_HEIGHT,
    width: 0,
  }));
  const dayInName = matchedTotal > 0 && viewport.width > 0 && viewport.width < screenerBaseWidth(edgePx, matchedColumnPx(matchedTotal)) + dayColumnWidth + LIST_COLUMN_GAP;
  const columnCount = COL_COUNT + (matchedTotal > 0 ? 1 : 0) - (dayInName ? 1 : 0);

  const resolveScroller = useCallback((): HTMLElement | null => {
    return table.current?.closest<HTMLElement>("[data-screener-scroll]") ?? null;
  }, []);

  const measureViewport = useCallback(() => {
    const scroller = resolveScroller();
    const cssRowHeight = scroller ? parseFloat(getComputedStyle(scroller).getPropertyValue("--row-h")) : 0;
    const rowHeight = !desktop ? PHONE_ROW_HEIGHT : cssRowHeight > 0 ? cssRowHeight + PAIR_ROW_EXTRA_PX : desktopRowHeight;
    if (!scroller) {
      setViewport((prev) => (prev.rowHeight === rowHeight ? prev : { ...prev, rowHeight }));
      return;
    }
    const top = Math.floor(Math.max(0, scroller.scrollTop) / rowHeight) * rowHeight;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : FIRST_PAINT_HEIGHT;
    const width = scroller.clientWidth;
    setViewport((prev) => (prev.top === top && prev.height === height && prev.rowHeight === rowHeight && prev.width === width ? prev : { top, height, rowHeight, width }));
  }, [desktop, desktopRowHeight, resolveScroller]);

  useLayoutEffect(() => {
    measureViewport();
    const scroller = resolveScroller();
    if (!scroller) return;
    scroller.addEventListener("scroll", measureViewport, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureViewport) : null;
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", measureViewport);
      observer?.disconnect();
    };
  }, [measureViewport, resolveScroller]);

  const slice = useMemo(() => {
    const range = visibleRowRange(viewport.top, viewport.height, rows.length, viewport.rowHeight, VIRTUAL_OVERSCAN);
    return {
      start: range.start,
      end: range.end,
      topSpacerHeight: range.start * viewport.rowHeight,
      bottomSpacerHeight: (rows.length - range.end) * viewport.rowHeight,
    };
  }, [rows.length, viewport.top, viewport.height, viewport.rowHeight]);

  const visibleRows = useMemo(() => rows.slice(slice.start, slice.end), [rows, slice.start, slice.end]);

  useEffect(() => {
    if (!keyboardFocus || keyboardFocus.seq === handledSeq.current) return;
    handledSeq.current = keyboardFocus.seq;
    const escapedKey = CSS.escape(keyboardFocus.key);
    const existing = table.current?.querySelector<HTMLTableRowElement>(`tr[data-row-key="${escapedKey}"]`);
    if (existing) {
      existing.scrollIntoView({ block: "nearest" });
      existing.querySelector<HTMLButtonElement>("button[data-result-row]")?.focus({ preventScroll: true });
      return;
    }
    const scroller = resolveScroller();
    const index = rows.findIndex((row) => pastRowKey(row) === keyboardFocus.key);
    if (!scroller || index < 0) return;
    const itemTop = index * viewport.rowHeight;
    const itemBottom = itemTop + viewport.rowHeight;
    if (itemTop < scroller.scrollTop) scroller.scrollTop = Math.max(0, itemTop);
    else if (itemBottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, itemBottom - scroller.clientHeight);
    measureViewport();
    requestAnimationFrame(() => {
      table.current?.querySelector<HTMLButtonElement>(`tr[data-row-key="${escapedKey}"] button[data-result-row]`)?.focus({ preventScroll: true });
    });
  }, [keyboardFocus, rows, viewport.rowHeight, resolveScroller, measureViewport]);

  return (
    <>
    <table
      ref={table}
      aria-label={`${screen.name} 과거 결과`}
      className="w-full table-fixed border-collapse text-row tabular-nums"
    >
      <colgroup>
        <col style={{ width: edgePx + LIST_MARK_WIDTH }} />
        <col />
        {!dayInName && <col style={{ width: dayColumnWidth + LIST_COLUMN_GAP }} />}
        <col style={{ width: LIST_COLUMN_GAP + LIST_PRICE_WIDTH + (matchedTotal === 0 ? edgePx : 0) }} />
        {matchedTotal > 0 && <col style={{ width: LIST_COLUMN_GAP + matchedColumnPx(matchedTotal) + edgePx }} />}
      </colgroup>
      <TableHead className="sticky top-0 z-[var(--z-sticky)]">
        <tr className={matchedTotal === 0 ? "sr-only" : undefined}>
          <td aria-hidden="true" />
          <th scope="col" data-align="start" className={CELL_AFTER_FIRST}>종목</th>
          {!dayInName && <th scope="col" data-align="end" className={CELL_AFTER_FIRST}>매칭일</th>}
          <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} ${matchedTotal === 0 ? "pr-[var(--win-pad-x)]" : ""}`}>종가</th>
          {matchedTotal > 0 && <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)]`}>{MATCHED_LABEL}</th>}
        </tr>
      </TableHead>
      <tbody>
        {slice.topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: slice.topSpacerHeight }}><td colSpan={columnCount} className="p-0" /></tr>}
        {visibleRows.map((row) => {
          const key = pastRowKey(row);
          return (
            <PastResultRow
              key={key}
              windowId={windowId}
              row={row}
              active={selectedKey !== null && key === selectedKey}
              desktop={desktop}
              referenceYear={referenceYear}
              matchedTotal={matchedTotal}
              dayInName={dayInName}
              onSelect={onSelect}
              rowMenuOf={rowMenuOf}
            />
          );
        })}
        {slice.bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: slice.bottomSpacerHeight }}><td colSpan={columnCount} className="p-0" /></tr>}
      </tbody>
    </table>
    {rowMenu}
    </>
  );
});

export interface PastResultsProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly run: PastRun;
  readonly hold: Hold | null;
  readonly rows: readonly ScreenerHistoryRow[];
  readonly blocks: readonly PastBlock[];
  readonly selectedKey: string | null;
  readonly keyboardFocus: PastKeyboardFocusRequest | null;
  readonly onSearch: () => void;
  readonly onEdit: () => void;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

function renderPastBody(
  props: PastResultsProps,
  result: ScreenerHistoryResult | null,
  searching: boolean,
  failed: Extract<PastRun, { kind: "failed" }> | null,
  matchedTotal: number,
  scroller: RefObject<HTMLDivElement | null>,
) {
  if (result) {
    if (props.rows.length === 0) {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="결과 없음"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={props.onEdit}><PenIcon size={14} />조건식 고치기</button>}
          >
            {result.from} ~ {result.to} 기간에 {matchedConditionTotal(props.screen) > 0 ? "조건에 맞는" : "조건을 모두 만족한"} 종목이 없습니다.
          </StatePanel>
        </div>
      );
    }
    return (
      <>
        <div ref={scroller} data-screener-scroll className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
          <PastResultTable
            windowId={props.windowId}
            screen={props.screen}
            result={result}
            rows={props.rows}
            matchedTotal={matchedTotal}
            selectedKey={props.selectedKey}
            keyboardFocus={props.keyboardFocus}
            onSelect={props.onSelect}
          />
          {result.truncated && (
            <p
              data-past-truncated
              role="status"
              className="px-[var(--win-pad-x)] py-2 text-center text-xs text-text-3"
            >
              {count(result.total)}건 가운데 {count(result.rows.length)}건까지 표시
            </p>
          )}
        </div>
        <OverlayScrollbar scroller={scroller} />
      </>
    );
  }
  if (failed) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <StatePanel
          title="검색하지 못했습니다"
          tone="danger"
          action={<RetryButton disabled={props.blocks.length > 0 || props.hold !== null} onClick={props.onSearch} />}
        >
          {failed.error.message}
        </StatePanel>
      </div>
    );
  }
  if (searching) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <p role="status" className="flex h-[var(--ctl-m)] flex-none items-center gap-2 px-3 text-s text-text-2">
          <SpinnerIcon size={12} />과거 기간을 찾는 중
        </p>
        <div aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex h-[var(--row-pair-h)] items-center gap-2 px-3">
              <span className="size-[var(--list-mark)] flex-none rounded-full bg-raised" />
              <span className="h-3 flex-1 rounded-s bg-raised" style={{ maxWidth: `${60 - (index % 3) * 12}%` }} />
              <span className="h-3 w-16 rounded-s bg-raised" />
              <span className="h-4 w-16 rounded-s bg-raised" />
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (props.blocks.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <StatePanel title="기간을 고르고 검색을 누르세요">
          같은 종목은 처음 든 날만 나옵니다. Ctrl+Enter로 바로 검색할 수 있습니다.
        </StatePanel>
      </div>
    );
  }
  return null;
}

export function PastResults(props: PastResultsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const shown = pastShownOf(props.run);
  const result = shown?.result ?? null;
  const matchedTotal = shown?.screenKey === screenKey(props.screen) ? matchedConditionTotal(props.screen) : 0;
  const searching = props.run.kind === "running";
  const failed = props.run.kind === "failed" ? props.run : null;
  const skippedExcludes = result?.skippedExcludes ?? [];
  const orderedSkipped = skippedExcludes.length > 0
    ? [...excludedInOrder(skippedExcludes), ...skippedExcludes.filter((kind) => !(kind in EXCLUDE_LABEL))]
    : [];
  const skippedLabels = orderedSkipped.map((kind) => EXCLUDE_LABEL[kind] ?? kind).join("·");

  if (props.hold && holdReplacesResult(props.hold, result !== null)) {
    return (
      <section aria-label="과거 결과" className="relative flex min-h-0 flex-1 flex-col">
        <PastBlockBand blocks={props.blocks} onEdit={props.onEdit} />
        <HoldPanel hold={props.hold} />
      </section>
    );
  }

  return (
    <section aria-label="과거 결과" aria-busy={searching} className="relative flex min-h-0 flex-1 flex-col">
      <PastBlockBand blocks={props.blocks} onEdit={props.onEdit} />
      {failed && result && (
        <div role="alert" className="flex flex-none items-start gap-2 border-b border-line-subtle px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block text-danger">검색하지 못했습니다: {failed.error.message}</span>
            <span className="block text-xs text-text-3">이전 결과를 그대로 보입니다</span>
          </span>
          <RetryButton disabled={props.blocks.length > 0 || props.hold !== null} onClick={props.onSearch} />
        </div>
      )}
      {orderedSkipped.length > 0 && (
        <p
          data-past-skipped-note
          role="status"
          title={`${skippedLabels} · ${PAST_STATUS_EXCLUDE_NOTE}`}
          className="flex-none truncate border-b border-line-subtle px-3 py-1 text-xs text-text-3"
        >
          <span className="text-text-2">{skippedLabels}</span>
          {" · "}
          <span>{PAST_STATUS_EXCLUDE_NOTE}</span>
        </p>
      )}
      {renderPastBody(props, result, searching, failed, matchedTotal, scroller)}
    </section>
  );
}
