import { Fragment, memo, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  hasMinuteConditions,
  isRankColumn,
  matchedDateText,
  SCREENER_COLUMN_LABEL,
  type ResultSort,
  type ResultSortKey,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { WATCH_COLUMN_LABEL } from "../../lib/watchlist";
import { densitySpec, listRowHeightPx, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useDensity } from "../../stores/ui";
import type { WindowId } from "../../layout/kinds";
import { addRowToCompare } from "../list/symbolRowMenu";
import { TableHead } from "../ui/ColHead";
import { visibleRowRange } from "../order/priceRange";
import { MATCHED_LABEL, matchedColumnPx, matchedConditionTotal, MatchedConditions } from "./MatchedConditions";
import { SymbolRowMenu, type SymbolMenuPlace } from "../watch/SymbolRowMenu";
import { activeScreenerColumns, isPairRowColumn, matchedColumnSpan, screenerColumnWidth, useShownColumnPrefs } from "./ScreenerColumnPicker";
import {
  LIST_COLUMN_GAP,
  LIST_MARK_WIDTH,
  LIST_PAIR_ROW_HEIGHT,
  LIST_PRICE_WIDTH,
  listRowFill,
  PairCell,
} from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import type { MenuItem } from "../menu/Menu";
import type { ScreenerLineLevel } from "../../api/generated/ScreenerLineLevel";
import { levelOf, useDayLines } from "./dayLines";
import { DayPicture } from "./DayPicture";
import { pictureNameWidth } from "./pictureWidth";
import {
  type ColumnMaxes,
  computeColumnMaxes,
  formatSignedMillion,
  renderExtraContent,
  renderNameContent,
  renderPriceContent,
  renderSignedRate,
  renderTradedContent,
} from "./resultCellHelpers";
import type { ResultTableDiff, RowDiffStatus, ValueFlashDirection } from "./resultDiff";
import { computeAnchoredScrollTop } from "./results";
import "../../styles/screener-live.css";

const CELL_AFTER_FIRST = "pl-2";
const flashClass = (flash: ValueFlashDirection | null) => (flash !== null ? "scr-cell-flash" : "");

export interface KeyboardFocusRequest {
  code: SymbolCode;
  seq: number;
}

const PHONE_ROW_HEIGHT = 48;
const FIRST_PAINT_HEIGHT = 600;
const VIRTUAL_OVERSCAN = 12;

interface ResultRowProps {
  readonly windowId: WindowId | null;
  readonly row: ScreenerRow;
  readonly active: boolean;
  readonly menuOpen: boolean;
  readonly desktop: boolean;
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly activeExtra: readonly ScreenerExtraColumn[];
  readonly matchedTotal: number;
  readonly pictured: boolean;
  readonly level: ScreenerLineLevel | null;
  readonly showBars: boolean;
  readonly maxes: ColumnMaxes;
  readonly diffKind: RowDiffStatus["kind"];
  readonly showNewBadge: boolean;
  readonly closeFlash: ValueFlashDirection | null;
  readonly changeRateFlash: ValueFlashDirection | null;
  readonly flashTurn: string | undefined;
  readonly onSelect: (code: SymbolCode) => void;
  readonly onOpenMenu: (code: SymbolCode, x: number, y: number, restoreFocus: boolean) => void;
  readonly onRowClick: (detail: number) => void;
}

const ResultRow = memo(function ResultRow({
  windowId,
  row,
  active,
  menuOpen,
  desktop,
  screen,
  asOf,
  activeExtra,
  matchedTotal,
  pictured,
  level,
  showBars,
  maxes,
  diffKind,
  showNewBadge,
  closeFlash,
  changeRateFlash,
  flashTurn,
  onSelect,
  onOpenMenu,
  onRowClick,
}: ResultRowProps) {
  const diffClass = diffKind === "entered" ? "scr-row-entered" : diffKind === "exited" ? "scr-row-exited" : "";
  return (
    <tr
      data-code={row.symbol}
      data-active={active || undefined}
      data-diff={diffKind !== "active" ? diffKind : undefined}
      aria-selected={active}
      {...(desktop ? symbolDragProps({ code: row.symbol, name: row.name, sourceWindow: windowId }) : {})}
      onClick={(e) => {
        onRowClick(e.detail);
        onSelect(row.symbol);
      }}
      onContextMenu={desktop ? (e) => { e.preventDefault(); onOpenMenu(row.symbol, e.clientX, e.clientY, false); } : undefined}
      className={`${LIST_PAIR_ROW_HEIGHT} scroll-mt-7 cursor-pointer phone:h-12 ${listRowFill(active)} ${diffClass}`}
    >
      <td className="pl-[var(--win-pad-x)]"><SymbolMark code={row.symbol} name={row.name} /></td>
      <td className={CELL_AFTER_FIRST}>
        <PairCell bottom={renderTradedContent(row)} top={(
        <button
          type="button"
          data-chart-control
          data-result-row
          aria-current={active || undefined}
          className="block w-full min-w-0 text-left"
          aria-haspopup={desktop ? "menu" : undefined}
          aria-expanded={desktop ? menuOpen : undefined}
          aria-keyshortcuts={desktop ? "Shift+Enter Shift+F10" : undefined}
          onKeyDown={desktop ? (e) => {
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              const box = e.currentTarget.getBoundingClientRect();
              onOpenMenu(row.symbol, box.x, box.bottom, true);
            } else if (e.shiftKey && e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
              e.preventDefault();
              const cellId = useSelectionStore.getState().activeCell;
              addRowToCompare(cellId, chartWindow(useLayoutStore.getState().layout, cellId), row.symbol, row.name);
            }
          } : undefined}
        >
          {renderNameContent(row, showNewBadge)}
        </button>
        )} />
      </td>
      {pictured && <td aria-hidden="true" className="overflow-visible pl-3 pr-1"><DayPicture row={{ ...row, day: asOf }} level={level} /></td>}
      {activeExtra.map((col) => {
        const pad = CELL_AFTER_FIRST;
        if (col === "programNetMillionWon") {
          const val = row.programNetMillionWon;
          return (
            <td key={col} className={`${pad} text-right text-row`} title={val === undefined ? undefined : formatSignedMillion(val)}>
              {renderExtraContent(col, row, screen, asOf, showBars, maxes)}
            </td>
          );
        }
        if (col === "whaleNetMillionWon") {
          const val = row.whaleNetMillionWon;
          return (
            <td key={col} className={`${pad} text-right text-row`} title={val === undefined ? undefined : formatSignedMillion(val)}>
              {renderExtraContent(col, row, screen, asOf, showBars, maxes)}
            </td>
          );
        }
        if (col === "viCount" || isRankColumn(col)) {
          return (
            <td key={col} className={`${pad} text-right text-row text-text-2`}>
              {renderExtraContent(col, row, screen, asOf, showBars, maxes)}
            </td>
          );
        }
        const matched = matchedDateText(screen, row, asOf);
        return (
          <td key={col} title={matched.text} className={`${pad} truncate text-right ${row.matchedAt !== undefined ? "text-row-sub" : "text-row"} ${matched.current ? "font-[500] text-text" : "text-text-3"}`}>
            {matched.text}
          </td>
        );
      })}
      <td className={`${CELL_AFTER_FIRST} ${matchedTotal === 0 ? "pr-[var(--win-pad-x)]" : ""}`}>
        <PairCell
          align="end"
          top={(
            <span data-cell="close" data-flash={closeFlash ?? undefined} data-flash-turn={closeFlash !== null ? flashTurn : undefined} className={flashClass(closeFlash)}>
              {renderPriceContent(row, asOf)}
            </span>
          )}
          bottom={(
            <span data-cell="changeRate" data-flash={changeRateFlash ?? undefined} data-flash-turn={changeRateFlash !== null ? flashTurn : undefined} className={flashClass(changeRateFlash)}>
              {renderSignedRate(row)}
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

interface Props {
  windowId?: WindowId | null;
  screen: Screen;
  asOf: ScreenerResult["asOf"];
  rows: readonly ScreenerRow[];
  selected: SymbolCode | null;
  keyboardFocus?: KeyboardFocusRequest | null;
  fittedExtra?: readonly ScreenerExtraColumn[];
  scrollerRef?: RefObject<HTMLDivElement | null>;
  sort: ResultSort;
  diff?: ResultTableDiff | null;
  onPurgeExited?(): void;
  onSelect(code: SymbolCode): void;
  menuOf?(code: SymbolCode, name: string): readonly MenuItem[];
}

export const ResultTable = memo(function ResultTable({
  windowId = null,
  screen,
  asOf,
  rows,
  selected,
  keyboardFocus = null,
  fittedExtra,
  scrollerRef,
  sort,
  diff = null,
  onPurgeExited,
  onSelect,
  menuOf,
}: Props) {
  const table = useRef<HTMLTableElement>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const lastPointerPos = useRef<{ x: number; y: number } | null>(null);
  const pointerClickPending = useRef(false);
  const handledKeyboardSeq = useRef(keyboardFocus?.seq ?? 0);
  const focusedCodeRef = useRef<SymbolCode | null>(null);
  const prevSelectedRef = useRef<SymbolCode | null>(null);
  const prevRowsSnapshotRef = useRef<{
    screenId: string;
    sortKey: ResultSortKey;
    sortDescending: boolean;
    rows: readonly ScreenerRow[];
  }>({
    screenId: screen.id,
    sortKey: sort.key,
    sortDescending: sort.descending,
    rows,
  });
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const density = useDensity();
  const desktopRowHeight = listRowHeightPx(density) + PAIR_ROW_EXTRA_PX;
  const { winPadXPx: edgePx, rowFontPx } = densitySpec(density);
  const [menu, setMenu] = useState<(SymbolMenuPlace & { readonly code: SymbolCode }) | null>(null);
  const { extraColumns, hiddenAutoColumns, showBars } = useShownColumnPrefs();
  const [viewport, setViewport] = useState(() => ({
    top: 0,
    height: FIRST_PAINT_HEIGHT,
    rowHeight: desktop ? desktopRowHeight : PHONE_ROW_HEIGHT,
    width: 0,
  }));

  const resolveScroller = useCallback((): HTMLElement | null => {
    if (scrollerRef?.current) return scrollerRef.current;
    return table.current?.closest<HTMLElement>("[data-screener-scroll]") ?? null;
  }, [scrollerRef]);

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

  const blurRowFocus = useCallback(() => {
    focusedCodeRef.current = null;
    const root = table.current;
    const activeEl = document.activeElement;
    if (root && activeEl instanceof HTMLElement && activeEl.closest("tbody") === root.tBodies[0]) {
      activeEl.blur();
    }
  }, []);
  const handleRowClick = useCallback((detail: number) => {
    const fromPointer = detail > 0 || pointerClickPending.current;
    pointerClickPending.current = false;
    if (fromPointer) blurRowFocus();
  }, [blurRowFocus]);
  const openMenu = useCallback((code: SymbolCode, x: number, y: number, restoreFocus: boolean) => {
    const rowButton = table.current?.querySelector<HTMLButtonElement>(`tr[data-code="${CSS.escape(code)}"] button`) ?? null;
    if (restoreFocus) rowButton?.focus();
    else blurRowFocus();
    menuFocusRef.current = restoreFocus ? rowButton : null;
    setMenu({ code, x, y, restoreFocus });
  }, [blurRowFocus]);
  const menuRow = menu && rows.find((row) => row.symbol === menu.code);
  useEffect(() => { if (menu && !menuRow) setMenu(null); }, [menu, menuRow]);

  const revealCode = useCallback((code: SymbolCode, focus: boolean) => {
    const root = table.current;
    const existing = root && [...root.querySelectorAll<HTMLTableRowElement>("tbody tr[data-code]")].find((candidate) => candidate.dataset.code === code);
    if (existing) {
      existing.scrollIntoView({ block: "nearest" });
      if (focus) existing.querySelector<HTMLButtonElement>("button[data-result-row]")?.focus({ preventScroll: true });
      return;
    }
    const scroller = resolveScroller();
    const index = rows.findIndex((candidate) => candidate.symbol === code);
    if (!scroller || index < 0) return;
    const rowTop = index * viewport.rowHeight;
    const rowBottom = rowTop + viewport.rowHeight;
    const headHeight = root?.tHead?.getBoundingClientRect().height ?? 0;
    if (rowTop < scroller.scrollTop + headHeight) scroller.scrollTop = Math.max(0, rowTop - headHeight);
    else if (rowBottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, rowBottom - scroller.clientHeight);
    measureViewport();
    if (focus) {
      requestAnimationFrame(() => {
        table.current?.querySelector<HTMLButtonElement>(`tr[data-code="${CSS.escape(code)}"] button[data-result-row]`)?.focus({ preventScroll: true });
      });
    }
  }, [rows, viewport.rowHeight, resolveScroller, measureViewport]);

  useEffect(() => {
    if (!keyboardFocus || keyboardFocus.seq === handledKeyboardSeq.current) return;
    handledKeyboardSeq.current = keyboardFocus.seq;
    focusedCodeRef.current = keyboardFocus.code;
    revealCode(keyboardFocus.code, true);
  }, [keyboardFocus, revealCode]);
  useEffect(() => {
    if (selected === prevSelectedRef.current) return;
    prevSelectedRef.current = selected;
    if (!selected) return;
    const root = table.current;
    const shouldFocus = Boolean(root && document.activeElement?.closest("tbody") === root.tBodies[0]);
    if (shouldFocus) focusedCodeRef.current = selected;
    revealCode(selected, shouldFocus);
  }, [selected, revealCode]);

  useLayoutEffect(() => {
    const previous = prevRowsSnapshotRef.current;
    prevRowsSnapshotRef.current = {
      screenId: screen.id,
      sortKey: sort.key,
      sortDescending: sort.descending,
      rows,
    };
    if (
      previous.rows === rows ||
      previous.screenId !== screen.id ||
      previous.sortKey !== sort.key ||
      previous.sortDescending !== sort.descending
    ) {
      return;
    }

    const scroller = resolveScroller();
    if (scroller) {
      const maxScrollTop =
        scroller.clientHeight > 0 ? Math.max(0, rows.length * viewport.rowHeight - scroller.clientHeight) : undefined;
      const nextScrollTop = computeAnchoredScrollTop({
        prevScrollTop: scroller.scrollTop,
        rowHeight: viewport.rowHeight,
        prevRows: previous.rows,
        nextRows: rows,
        maxScrollTop,
      });
      if (nextScrollTop !== null && nextScrollTop !== scroller.scrollTop) {
        scroller.scrollTop = nextScrollTop;
        measureViewport();
      }
    }

    const focusedCode = focusedCodeRef.current;
    if (focusedCode === null) return;
    const stillPresent = rows.some((candidate) => candidate.symbol === focusedCode);
    if (!stillPresent) {
      focusedCodeRef.current = null;
      return;
    }
    const root = table.current;
    const tbody = root?.tBodies[0] ?? null;
    const activeEl = document.activeElement;
    const focusIsExternal =
      activeEl !== null &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      tbody !== null &&
      !tbody.contains(activeEl);
    if (focusIsExternal) return;
    const targetButton = root?.querySelector<HTMLButtonElement>(
      `tr[data-code="${CSS.escape(focusedCode)}"] button[data-result-row]`,
    );
    if (targetButton && document.activeElement !== targetButton) {
      targetButton.focus({ preventScroll: true });
    }
  }, [screen.id, sort.key, sort.descending, rows, viewport.rowHeight, resolveScroller, measureViewport]);

  const computedExtra = useMemo(
    () => activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns),
    [screen.conditions, extraColumns, hiddenAutoColumns],
  );
  const activeExtra = useMemo(() => (fittedExtra ?? computedExtra).filter((column) => !isPairRowColumn(column)), [fittedExtra, computedExtra]);
  const matched = useMemo(() => matchedColumnSpan(rows, asOf, hasMinuteConditions(screen)), [rows, asOf, screen]);
  const isMinuteResult = matched !== "day";
  const matchedTotal = matchedConditionTotal(screen);
  const columns = useMemo<readonly { key: ResultSortKey; label: string }[]>(
    () => [
      { key: "name", label: "종목" },
      ...activeExtra.map((key) => ({ key, label: key === "matchedDate" && isMinuteResult ? "기준 봉" : SCREENER_COLUMN_LABEL[key] })),
      { key: "close", label: WATCH_COLUMN_LABEL.price },
    ],
    [activeExtra, isMinuteResult],
  );
  const priceColumnPx = LIST_COLUMN_GAP + LIST_PRICE_WIDTH + (matchedTotal === 0 ? edgePx : 0);
  const matchedPx = matchedTotal > 0 ? LIST_COLUMN_GAP + matchedColumnPx(matchedTotal) + edgePx : 0;
  const extraPx = activeExtra.map((column) => screenerColumnWidth(column, matched, rowFontPx) + LIST_COLUMN_GAP);
  const nameWidth = desktop ? pictureNameWidth(viewport.width, edgePx + LIST_MARK_WIDTH + LIST_COLUMN_GAP + extraPx.reduce((sum, width) => sum + width, 0) + priceColumnPx + matchedPx) : null;
  const pictured = nameWidth !== null;
  const level = useMemo(() => levelOf(screen), [screen]);
  const cellCount = columns.length + (matchedTotal > 0 ? 2 : 1) + (pictured ? 1 : 0);
  const maxes = useMemo<ColumnMaxes>(() => computeColumnMaxes(rows), [rows]);

  const showExitedBar = Boolean(diff && diff.exitedCount > 0 && onPurgeExited);

  const range = visibleRowRange(viewport.top, viewport.height, rows.length, viewport.rowHeight, VIRTUAL_OVERSCAN);
  const topSpacerHeight = range.start * viewport.rowHeight;
  const bottomSpacerHeight = (rows.length - range.end) * viewport.rowHeight;
  const visibleRows = useMemo(() => rows.slice(range.start, range.end), [rows, range.start, range.end]);
  const lineRows = useMemo(() => visibleRows.map((row) => ({ symbol: row.symbol, day: asOf })), [visibleRows, asOf]);
  useDayLines(lineRows, level, pictured);

  return <>
  {diff?.announcement !== undefined && (
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {diff.announcement}
    </span>
  )}
  <table
    ref={table}
    aria-label={`${screen.name} 결과`}
    className="w-full table-fixed border-collapse text-row tabular-nums"
    onKeyDownCapture={() => {
      pointerClickPending.current = false;
    }}
    onDragStartCapture={() => {
      pointerClickPending.current = false;
      blurRowFocus();
    }}
    onPointerMove={(e) => {
      if (e.pointerType !== "mouse") return;
      const previous = lastPointerPos.current;
      if (previous && previous.x === e.clientX && previous.y === e.clientY) return;
      lastPointerPos.current = { x: e.clientX, y: e.clientY };
      blurRowFocus();
    }}
  >
    <colgroup>
      <col style={{ width: edgePx + LIST_MARK_WIDTH }} />
      <col style={pictured ? { width: LIST_COLUMN_GAP + nameWidth } : undefined} />
      {pictured && <col />}
      {activeExtra.map((col, at) => (
        <col key={col} style={{ width: extraPx[at] }} />
      ))}
      <col style={{ width: priceColumnPx }} />
      {matchedTotal > 0 && <col style={{ width: matchedPx }} />}
    </colgroup>
    <TableHead className="sticky top-0 z-[var(--z-sticky)]">
      <tr className={activeExtra.length === 0 && matchedTotal === 0 ? "sr-only" : undefined}>
        <td aria-hidden="true" />
        {columns.map(({ key, label }, index) => (
          <Fragment key={key}>
          <th
            scope="col"
            data-align={index === 0 ? "start" : "end"}
            aria-sort={sort.key !== key ? undefined : sort.descending ? "descending" : "ascending"}
            className={`${CELL_AFTER_FIRST} ${index === columns.length - 1 && matchedTotal === 0 ? "pr-[var(--win-pad-x)]" : ""}`}
          >
            {label}
          </th>
          {index === 0 && pictured && <td aria-hidden="true" />}
          </Fragment>
        ))}
        {matchedTotal > 0 && <th scope="col" data-align="end" className={`${CELL_AFTER_FIRST} pr-[var(--win-pad-x)]`}>{MATCHED_LABEL}</th>}
      </tr>
      {showExitedBar && diff && onPurgeExited && (
        <tr data-exited-bar className="scr-diff-bar">
          <td colSpan={cellCount} className="px-[var(--win-pad-x)] py-1">
            <div className="flex items-center justify-between gap-2 text-row-sub text-text-2">
              <span>이탈 {diff.exitedCount.toLocaleString("ko-KR")}종목</span>
              <button
                type="button"
                data-chart-control
                className="scr-purge-btn text-row-sub"
                onClick={onPurgeExited}
              >
                이탈 제외
              </button>
            </div>
          </td>
        </tr>
      )}
    </TableHead>
    <tbody
      onFocusCapture={(e) => {
        if (e.target instanceof HTMLElement) {
          const code = e.target.closest<HTMLTableRowElement>("tr[data-code]")?.dataset.code ?? null;
          if (code !== null) focusedCodeRef.current = code;
        }
      }}
      onBlurCapture={(e) => {
        const tbody = table.current?.tBodies[0] ?? null;
        if (e.relatedTarget instanceof Node && tbody !== null && !tbody.contains(e.relatedTarget)) {
          focusedCodeRef.current = null;
        }
      }}
      onPointerDown={(e) => {
        pointerClickPending.current = e.button === 0;
        lastPointerPos.current = { x: e.clientX, y: e.clientY };
        blurRowFocus();
      }}
    >
      {topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: topSpacerHeight }}><td colSpan={cellCount} className="p-0" /></tr>}
      {visibleRows.map((row) => {
        const tracked = diff?.entries.get(row.symbol);
        const diffKind = tracked?.status.kind ?? "active";
        const showNewBadge = diffKind === "entered";
        const closeFlash = tracked?.flash?.close ?? null;
        const changeRateFlash = tracked?.flash?.changeRate ?? null;
        const flashTurn = tracked?.flash ? String(tracked.flash.seq % 2) : undefined;
        return (
          <ResultRow
            key={row.symbol}
            windowId={windowId}
            row={row}
            active={row.symbol === selected}
            menuOpen={menu?.code === row.symbol}
            desktop={desktop}
            screen={screen}
            asOf={asOf}
            activeExtra={activeExtra}
            matchedTotal={matchedTotal}
            pictured={pictured}
            level={level}
            showBars={showBars}
            maxes={maxes}
            diffKind={diffKind}
            showNewBadge={showNewBadge}
            closeFlash={closeFlash}
            changeRateFlash={changeRateFlash}
            flashTurn={flashTurn}
            onSelect={onSelect}
            onOpenMenu={openMenu}
            onRowClick={handleRowClick}
          />
        );
      })}
      {bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: bottomSpacerHeight }}><td colSpan={cellCount} className="p-0" /></tr>}
    </tbody>
  </table>
  {menu && menuRow && <SymbolRowMenu symbol={{ code: menuRow.symbol, name: menuRow.name }} place={menu} root={table} focusTarget={menuFocusRef} extra={menuOf?.(menuRow.symbol, menuRow.name)}
    onClose={() => setMenu((current) => current === menu ? null : current)} />}
  </>;
});
