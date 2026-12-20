import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import type { ScreenerHistorySort } from "../../api/generated/ScreenerHistorySort";
import type { WindowId } from "../../layout/kinds";
import { direction, formatMillionWonCompact, formatPercent, formatPrice } from "../../lib/format";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { EXCLUDE_LABEL, excludedInOrder } from "../../lib/screener";
import { densitySpec, listRowHeightPx, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import { type PastRun, pastShownResult } from "../../stores/screener";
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
import { visibleRowRange } from "../order/priceRange";
import { TableHead } from "../ui/ColHead";
import { RetryButton, StatePanel } from "./ScreenerStatusBands";
import {
  formatPastDayHeading,
  groupPastRowsByDay,
  PAST_STATUS_EXCLUDE_NOTE,
  type PastBlock,
  pastRowKey,
} from "./pastEligibility";
import "./screenerPast.css";

const CELL_AFTER_FIRST = "pl-2";
const DAY_COLUMN_WIDTH = 64;
const PHONE_ROW_HEIGHT = 48;
const DAY_HEADER_HEIGHT = 26;
const FIRST_PAINT_HEIGHT = 600;
const VIRTUAL_OVERSCAN = 12;
const count = (n: number) => n.toLocaleString("ko-KR");

export interface PastKeyboardFocusRequest {
  readonly key: string;
  readonly seq: number;
}

type PastTableItem =
  | { readonly kind: "day"; readonly day: KstDate; readonly count: number }
  | { readonly kind: "row"; readonly row: ScreenerHistoryRow; readonly rowIndex: number };

function blockKey(block: PastBlock): string {
  return block.target.kind === "exclude" ? `ex:${block.target.exclude}` : `cond:${block.target.index}`;
}

function buildPastTableItems(rows: readonly ScreenerHistoryRow[], grouped: boolean): readonly PastTableItem[] {
  if (!grouped) {
    return rows.map((row, rowIndex) => ({ kind: "row", row, rowIndex }));
  }
  const items: PastTableItem[] = [];
  let rowIndex = 0;
  for (const group of groupPastRowsByDay(rows)) {
    items.push({ kind: "day", day: group.day, count: group.rows.length });
    for (const row of group.rows) {
      items.push({ kind: "row", row, rowIndex });
      rowIndex += 1;
    }
  }
  return items;
}

function visibleGroupedRange(
  offsets: readonly number[],
  itemCount: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): { readonly start: number; readonly end: number; readonly topSpacerHeight: number; readonly bottomSpacerHeight: number } {
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(0, viewportHeight);
  let lo = 0;
  let hi = itemCount;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1]! <= top) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  hi = itemCount;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid]! < bottom) lo = mid + 1;
    else hi = mid;
  }
  const last = lo;
  const start = Math.max(0, first - overscan);
  const end = Math.min(itemCount, last + overscan);
  const totalHeight = offsets[itemCount] ?? 0;
  return {
    start,
    end,
    topSpacerHeight: offsets[start] ?? 0,
    bottomSpacerHeight: Math.max(0, totalHeight - (offsets[end] ?? totalHeight)),
  };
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
  readonly showDayColumn: boolean;
  readonly referenceYear: string;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

const PastResultRow = memo(function PastResultRow({
  windowId,
  row,
  active,
  desktop,
  showDayColumn,
  referenceYear,
  onSelect,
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
              className="block w-full min-w-0 text-left outline-none"
            >
              <span className="flex min-w-0 items-center gap-1">
                <SymbolName name={row.name} />
              </span>
            </button>
          )}
          bottom={(
            <span data-cell="tradedMillionWon">
              {row.tradedMillionWon === undefined ? "—" : formatMillionWonCompact(row.tradedMillionWon)}
            </span>
          )}
        />
      </td>
      {showDayColumn && (
        <td data-cell="day" title={row.day} className={`${CELL_AFTER_FIRST} truncate text-right text-row text-text-3`}>
          {shortDay}
        </td>
      )}
      <td className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)]`}>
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
    </tr>
  );
});

interface PastResultTableProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly result: ScreenerHistoryResult;
  readonly rows: readonly ScreenerHistoryRow[];
  readonly sort: ScreenerHistorySort;
  readonly selectedKey: string | null;
  readonly keyboardFocus: PastKeyboardFocusRequest | null;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

export const PastResultTable = memo(function PastResultTable({
  windowId,
  screen,
  result,
  rows,
  sort,
  selectedKey,
  keyboardFocus,
  onSelect,
}: PastResultTableProps) {
  const table = useRef<HTMLTableElement>(null);
  const handledSeq = useRef(keyboardFocus?.seq ?? 0);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const density = useDensity();
  const desktopRowHeight = listRowHeightPx(density) + PAIR_ROW_EXTRA_PX;
  const edgePx = densitySpec(density).winPadXPx;
  const grouped = sort === "day_desc" || sort === "day_asc";
  const referenceYear = result.to.slice(0, 4);
  const colCount = grouped ? 3 : 4;

  const [viewport, setViewport] = useState(() => ({
    top: 0,
    height: FIRST_PAINT_HEIGHT,
    rowHeight: desktop ? desktopRowHeight : PHONE_ROW_HEIGHT,
  }));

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
    setViewport((prev) => (prev.top === top && prev.height === height && prev.rowHeight === rowHeight ? prev : { top, height, rowHeight }));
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

  const items = useMemo(() => buildPastTableItems(rows, grouped), [rows, grouped]);

  const itemOffsets = useMemo(() => {
    if (!grouped) return null;
    const offsets = new Array<number>(items.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < items.length; i += 1) {
      offsets[i + 1] = offsets[i]! + (items[i]!.kind === "day" ? DAY_HEADER_HEIGHT : viewport.rowHeight);
    }
    return offsets;
  }, [grouped, items, viewport.rowHeight]);

  const slice = useMemo(() => {
    if (itemOffsets) {
      return visibleGroupedRange(itemOffsets, items.length, viewport.top, viewport.height, VIRTUAL_OVERSCAN);
    }
    const range = visibleRowRange(viewport.top, viewport.height, items.length, viewport.rowHeight, VIRTUAL_OVERSCAN);
    return {
      start: range.start,
      end: range.end,
      topSpacerHeight: range.start * viewport.rowHeight,
      bottomSpacerHeight: (items.length - range.end) * viewport.rowHeight,
    };
  }, [itemOffsets, items.length, viewport.top, viewport.height, viewport.rowHeight]);

  const visibleItems = useMemo(() => items.slice(slice.start, slice.end), [items, slice.start, slice.end]);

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
    const index = items.findIndex((item) => item.kind === "row" && pastRowKey(item.row) === keyboardFocus.key);
    if (!scroller || index < 0) return;
    const itemTop = itemOffsets ? itemOffsets[index]! : index * viewport.rowHeight;
    const itemBottom = itemTop + viewport.rowHeight;
    const headHeight = table.current?.tHead?.getBoundingClientRect().height ?? 0;
    if (itemTop < scroller.scrollTop + headHeight) scroller.scrollTop = Math.max(0, itemTop - headHeight);
    else if (itemBottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, itemBottom - scroller.clientHeight);
    measureViewport();
    requestAnimationFrame(() => {
      table.current?.querySelector<HTMLButtonElement>(`tr[data-row-key="${escapedKey}"] button[data-result-row]`)?.focus({ preventScroll: true });
    });
  }, [keyboardFocus, items, itemOffsets, viewport.rowHeight, resolveScroller, measureViewport]);

  return (
    <table
      ref={table}
      aria-label={`${screen.name} 과거 결과`}
      className="w-full table-fixed border-collapse text-row tabular-nums"
    >
      <colgroup>
        <col style={{ width: edgePx + LIST_MARK_WIDTH }} />
        <col />
        {!grouped && <col style={{ width: DAY_COLUMN_WIDTH + LIST_COLUMN_GAP }} />}
        <col style={{ width: LIST_COLUMN_GAP + LIST_PRICE_WIDTH + edgePx }} />
      </colgroup>
      <TableHead className="sticky top-0 z-[var(--z-sticky)]">
        <tr className={grouped ? "sr-only" : undefined}>
          <td aria-hidden="true" />
          <th scope="col" data-align="start" className={CELL_AFTER_FIRST}>종목</th>
          {!grouped && <th scope="col" data-align="end" className={CELL_AFTER_FIRST}>매칭일</th>}
          <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)]`}>종가</th>
        </tr>
      </TableHead>
      <tbody>
        {slice.topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: slice.topSpacerHeight }}><td colSpan={colCount} className="p-0" /></tr>}
        {visibleItems.map((item) => {
          if (item.kind === "day") {
            return (
              <tr key={`day:${item.day}`} className="scr-day" data-day-group={item.day}>
                <td colSpan={colCount}>
                  <span>{formatPastDayHeading(item.day, referenceYear)}</span>
                  <span className="scr-day-n">{count(item.count)}</span>
                </td>
              </tr>
            );
          }
          const key = pastRowKey(item.row);
          return (
            <PastResultRow
              key={key}
              windowId={windowId}
              row={item.row}
              active={selectedKey !== null && key === selectedKey}
              desktop={desktop}
              showDayColumn={!grouped}
              referenceYear={referenceYear}
              onSelect={onSelect}
            />
          );
        })}
        {slice.bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: slice.bottomSpacerHeight }}><td colSpan={colCount} className="p-0" /></tr>}
      </tbody>
    </table>
  );
});

export interface PastResultsProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly run: PastRun;
  readonly rows: readonly ScreenerHistoryRow[];
  readonly sort: ScreenerHistorySort;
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
) {
  if (result) {
    if (props.rows.length === 0) {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="결과 없음"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={props.onEdit}><PenIcon size={14} />조건식 고치기</button>}
          >
            {result.from} ~ {result.to} 기간에 조건을 모두 만족한 종목이 없습니다.
          </StatePanel>
        </div>
      );
    }
    return (
      <>
        {result.truncated && (
          <p role="status" className="flex-none border-b border-line-subtle px-3 py-1 text-xs text-text-3">
            전체 {count(result.total)}건 가운데 {count(result.rows.length)}건을 보입니다.
          </p>
        )}
        <div data-screener-scroll className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]">
          <PastResultTable
            windowId={props.windowId}
            screen={props.screen}
            result={result}
            rows={props.rows}
            sort={props.sort}
            selectedKey={props.selectedKey}
            keyboardFocus={props.keyboardFocus}
            onSelect={props.onSelect}
          />
        </div>
      </>
    );
  }
  if (failed) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <StatePanel
          title="검색하지 못했습니다"
          tone="danger"
          action={<RetryButton disabled={props.blocks.length > 0} onClick={props.onSearch} />}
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
  const result = pastShownResult(props.run);
  const searching = props.run.kind === "running";
  const failed = props.run.kind === "failed" ? props.run : null;
  const skippedExcludes = result?.skippedExcludes ?? [];
  const orderedSkipped = skippedExcludes.length > 0
    ? [...excludedInOrder(skippedExcludes), ...skippedExcludes.filter((kind) => !(kind in EXCLUDE_LABEL))]
    : [];
  const skippedLabels = orderedSkipped.map((kind) => EXCLUDE_LABEL[kind] ?? kind).join("·");

  return (
    <section aria-label="과거 결과" aria-busy={searching} className="flex min-h-0 flex-1 flex-col">
      <PastBlockBand blocks={props.blocks} onEdit={props.onEdit} />
      {failed && result && (
        <div role="alert" className="flex flex-none items-start gap-2 border-b border-line-subtle px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block text-danger">검색하지 못했습니다: {failed.error.message}</span>
            <span className="block text-xs text-text-3">이전 결과를 그대로 보입니다</span>
          </span>
          <RetryButton disabled={props.blocks.length > 0} onClick={props.onSearch} />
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
      {renderPastBody(props, result, searching, failed)}
    </section>
  );
}
