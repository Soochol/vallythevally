import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerHistoryDay } from "../../api/generated/ScreenerHistoryDay";
import type { ScreenerLineLevel } from "../../api/generated/ScreenerLineLevel";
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
import { TableHead } from "../ui/ColHead";
import { MATCHED_LABEL, matchedColumnPx, matchedConditionTotal, MatchedConditions } from "./MatchedConditions";
import { OverlayScrollbar } from "../ui/OverlayScrollbar";
import { levelOf, useDayLines } from "./dayLines";
import { DayPicture } from "./DayPicture";
import { DAY_HEAD_PX, dayHeadFor, itemAt, itemsHeight, type PastItem, pastDayLabel, pastDays, pastItems } from "./pastDays";
import { PastDayStrip } from "./PastDayStrip";
import { pictureNameWidth } from "./pictureWidth";
import { screenerBaseWidth } from "./ScreenerColumnPicker";
import "./screenerPast.css";
import { HoldPanel, holdReplacesResult, RetryButton, StatePanel } from "./ScreenerStatusBands";
import {
  PAST_STATUS_EXCLUDE_NOTE,
  type PastBlock,
  pastRowKey,
} from "./pastEligibility";

const NO_DAYS: readonly ScreenerHistoryDay[] = [];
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

export interface PastSeekRequest {
  readonly day: KstDate;
  readonly seq: number;
}

interface PastResultRowProps {
  readonly windowId: WindowId | null;
  readonly row: ScreenerHistoryRow;
  readonly active: boolean;
  readonly desktop: boolean;
  readonly referenceYear: string;
  readonly matchedTotal: number;
  readonly dayInName: boolean;
  readonly dayColumn: boolean;
  readonly pictured: boolean;
  readonly level: ScreenerLineLevel | null;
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
  dayColumn,
  pictured,
  level,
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
                <SymbolName name={row.name} />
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
      {pictured && <td aria-hidden="true" className="overflow-visible pl-3 pr-1"><DayPicture row={row} level={level} /></td>}
      {dayColumn && (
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
  readonly grouped: boolean;
  readonly days: readonly ScreenerHistoryDay[];
  readonly seek: PastSeekRequest | null;
  readonly onDay: (day: KstDate | null) => void;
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
  grouped,
  days,
  seek,
  onDay,
  onSelect,
}: PastResultTableProps) {
  const handledSeek = useRef(seek?.seq ?? 0);
  const table = useRef<HTMLTableElement>(null);
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(table);
  const handledSeq = useRef(keyboardFocus?.seq ?? 0);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const density = useDensity();
  const desktopRowHeight = listRowHeightPx(density) + PAIR_ROW_EXTRA_PX;
  const edgePx = densitySpec(density).winPadXPx;
  const level = useMemo(() => levelOf(screen), [screen]);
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
  const dayInName = !grouped && matchedTotal > 0 && viewport.width > 0 && viewport.width < screenerBaseWidth(edgePx, matchedColumnPx(matchedTotal)) + dayColumnWidth + LIST_COLUMN_GAP;
  const dayColumn = !grouped && !dayInName;
  const priceColumnPx = LIST_COLUMN_GAP + LIST_PRICE_WIDTH + (matchedTotal === 0 ? edgePx : 0);
  const matchedPx = matchedTotal > 0 ? LIST_COLUMN_GAP + matchedColumnPx(matchedTotal) + edgePx : 0;
  const nameWidth = desktop ? pictureNameWidth(viewport.width, edgePx + LIST_MARK_WIDTH + LIST_COLUMN_GAP + (dayColumn ? dayColumnWidth + LIST_COLUMN_GAP : 0) + priceColumnPx + matchedPx) : null;
  const pictured = nameWidth !== null;
  const columnCount = COL_COUNT + (matchedTotal > 0 ? 1 : 0) - (dayColumn ? 0 : 1) + (pictured ? 1 : 0);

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
    const scrolled = Math.max(0, scroller.scrollTop);
    const top = grouped ? scrolled : Math.floor(scrolled / rowHeight) * rowHeight;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : FIRST_PAINT_HEIGHT;
    const width = scroller.clientWidth;
    setViewport((prev) => (prev.top === top && prev.height === height && prev.rowHeight === rowHeight && prev.width === width ? prev : { top, height, rowHeight, width }));
  }, [desktop, desktopRowHeight, grouped, resolveScroller]);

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

  const items = useMemo<readonly PastItem[]>(
    () => (grouped ? pastItems(rows, days, viewport.rowHeight) : rows.map((row, at) => ({ kind: "row", row, top: at * viewport.rowHeight, height: viewport.rowHeight }))),
    [grouped, rows, days, viewport.rowHeight],
  );
  const start = Math.max(0, itemAt(items, viewport.top) - VIRTUAL_OVERSCAN);
  const end = Math.min(items.length, itemAt(items, viewport.top + viewport.height) + 1 + VIRTUAL_OVERSCAN);
  const topSpacerHeight = items[start]?.top ?? 0;
  const bottomSpacerHeight = itemsHeight(items) - (items[end]?.top ?? itemsHeight(items));
  const visibleItems = useMemo(() => items.slice(start, end), [items, start, end]);
  const lineRows = useMemo(() => visibleItems.flatMap((item) => (item.kind === "row" ? [{ symbol: item.row.symbol, day: item.row.day }] : [])), [visibleItems]);
  useDayLines(lineRows, level, pictured);
  const top = items[Math.min(itemAt(items, viewport.top), items.length - 1)];
  const topDay = !grouped || top === undefined ? null : top.kind === "day" ? top.day : top.row.day;
  const topCount = topDay === null ? 0 : days.find(({ day }) => day === topDay)?.count ?? 0;
  useEffect(() => onDay(topDay), [topDay, onDay]);

  useEffect(() => {
    if (!seek || seek.seq === handledSeek.current) return;
    handledSeek.current = seek.seq;
    const scroller = resolveScroller();
    const head = dayHeadFor(items, seek.day);
    if (!scroller || head === null) return;
    scroller.scrollTop = head.top;
    measureViewport();
  }, [seek, items, resolveScroller, measureViewport]);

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
    const item = items.find((held) => held.kind === "row" && pastRowKey(held.row) === keyboardFocus.key);
    if (!scroller || item === undefined) return;
    const itemTop = item.top - (grouped ? DAY_HEAD_PX : 0);
    const itemBottom = item.top + item.height;
    if (itemTop < scroller.scrollTop) scroller.scrollTop = Math.max(0, itemTop);
    else if (itemBottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, itemBottom - scroller.clientHeight);
    measureViewport();
    requestAnimationFrame(() => {
      table.current?.querySelector<HTMLButtonElement>(`tr[data-row-key="${escapedKey}"] button[data-result-row]`)?.focus({ preventScroll: true });
    });
  }, [keyboardFocus, items, grouped, resolveScroller, measureViewport]);

  return (
    <>
    {topDay !== null && (
      <div aria-hidden="true" className="past-day-now" style={{ top: matchedTotal > 0 ? "var(--win-colhead-h)" : 0 }}>
        <span>{pastDayLabel(topDay, referenceYear)}<small>{count(topCount)}종목</small></span>
      </div>
    )}
    <table
      ref={table}
      aria-label={`${screen.name} 과거 결과`}
      className="w-full table-fixed border-collapse text-row tabular-nums"
    >
      <colgroup>
        <col style={{ width: edgePx + LIST_MARK_WIDTH }} />
        <col style={pictured ? { width: LIST_COLUMN_GAP + nameWidth } : undefined} />
        {pictured && <col />}
        {dayColumn && <col style={{ width: dayColumnWidth + LIST_COLUMN_GAP }} />}
        <col style={{ width: priceColumnPx }} />
        {matchedTotal > 0 && <col style={{ width: matchedPx }} />}
      </colgroup>
      <TableHead className="sticky top-0 z-[var(--z-sticky)]">
        <tr className={matchedTotal === 0 ? "sr-only" : undefined}>
          <td aria-hidden="true" />
          <th scope="col" data-align="start" className={CELL_AFTER_FIRST}>종목</th>
          {pictured && <td aria-hidden="true" />}
          {dayColumn && <th scope="col" data-align="end" className={CELL_AFTER_FIRST}>매칭일</th>}
          <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} ${matchedTotal === 0 ? "pr-[var(--win-pad-x)]" : ""}`}>종가</th>
          {matchedTotal > 0 && <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)]`}>{MATCHED_LABEL}</th>}
        </tr>
      </TableHead>
      <tbody>
        {topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: topSpacerHeight }}><td colSpan={columnCount} className="p-0" /></tr>}
        {visibleItems.map((item) => {
          if (item.kind === "day") {
            return (
              <tr key={item.day} data-past-day={item.day}>
                <td colSpan={columnCount} className="past-day">{pastDayLabel(item.day, referenceYear)}<small>{count(item.count)}종목</small></td>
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
              referenceYear={referenceYear}
              matchedTotal={matchedTotal}
              dayInName={dayInName}
              dayColumn={dayColumn}
              pictured={pictured}
              level={level}
              onSelect={onSelect}
              rowMenuOf={rowMenuOf}
            />
          );
        })}
        {bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: bottomSpacerHeight }}><td colSpan={columnCount} className="p-0" /></tr>}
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
  readonly grouped: boolean;
  readonly onSearch: () => void;
  readonly onEdit: () => void;
  readonly onSelect: (row: ScreenerHistoryRow) => void;
}

interface PastStrip {
  readonly days: readonly ScreenerHistoryDay[];
  readonly seek: PastSeekRequest | null;
  readonly onDay: (day: KstDate | null) => void;
}

function renderPastBody(
  props: PastResultsProps,
  result: ScreenerHistoryResult | null,
  searching: boolean,
  failed: Extract<PastRun, { kind: "failed" }> | null,
  matchedTotal: number,
  scroller: RefObject<HTMLDivElement | null>,
  strip: PastStrip,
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
            grouped={props.grouped}
            days={strip.days}
            seek={strip.seek}
            onDay={strip.onDay}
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
  return null;
}

export function PastResults(props: PastResultsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [seek, setSeek] = useState<PastSeekRequest | null>(null);
  const [shownDay, setShownDay] = useState<KstDate | null>(null);
  const shown = pastShownOf(props.run);
  const result = shown?.result ?? null;
  const matchedTotal = shown?.screenKey === screenKey(props.screen) ? matchedConditionTotal(props.screen) : 0;
  const days = useMemo(() => (result ? pastDays(result) : NO_DAYS), [result]);
  const selectedSymbol = props.selectedKey?.split("@")[0];
  const marked = useMemo(() => new Set(result?.rows.filter((row) => row.symbol === selectedSymbol).map((row) => row.day)), [result, selectedSymbol]);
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
      {result && props.rows.length > 0 && props.grouped && (
        <PastDayStrip days={days} shownDay={shownDay} marked={marked} referenceYear={result.to.slice(0, 4)} onSeek={(day) => setSeek((previous) => ({ day, seq: (previous?.seq ?? 0) + 1 }))} />
      )}
      {renderPastBody(props, result, searching, failed, matchedTotal, scroller, { days, seek, onDay: setShownDay })}
    </section>
  );
}
