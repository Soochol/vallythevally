import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { direction, formatMillionWonCompact, formatPercent, formatPrice, formatSignedMillionWonCompact, MINUS } from "../../lib/format";
import {
  hasMinuteConditions,
  kstDateFromUnix,
  matchedDateText,
  nextSort,
  SCREENER_COLUMN_LABEL,
  type ResultSort,
  type ResultSortKey,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { WATCH_COLUMN_LABEL } from "../../lib/watchlist";
import { listRowHeightPx } from "../../persist/density";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useDensity } from "../../stores/ui";
import type { WindowId } from "../../layout/kinds";
import { addRowToCompare } from "../list/symbolRowMenu";
import { ClockIcon, SortIcon } from "../icons";
import { visibleRowRange } from "../order/priceRange";
import { ResultRowMenu, type ResultMenuState } from "./ResultRowMenu";
import { activeScreenerColumns, screenerColumnWidth } from "./ScreenerColumnPicker";
import { LIST_HEAD } from "../list/ListHead";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { PHONE_DENSITY_HEIGHT, PHONE_VIRTUAL_MAX_ROWS, PHONE_VIRTUAL_OVERSCAN } from "../phone-ui/types";
import {
  LIST_COLUMN_GAP,
  LIST_EDGE,
  LIST_PRICE_WIDTH,
  LIST_RATE_WIDTH,
  LIST_ROW_HEIGHT,
  PriceText,
  RateBadge,
  SymbolName,
  listRowFill,
} from "../list/listRow";
import type { ResultTableDiff, RowDiffStatus, ValueFlashDirection } from "./resultDiff";
import { computeAnchoredScrollTop } from "./results";
import "../../styles/screener-live.css";

const BASE_COLUMNS: readonly { key: ResultSortKey; label: string }[] = [
  { key: "name", label: "종목" },
  { key: "close", label: WATCH_COLUMN_LABEL.price },
  { key: "changeRate", label: "등락률" },
];
const CELL_AFTER_FIRST = "pl-1";
export const RESULT_KEYS_HINT = "↑↓ 결과 이동 · ↵ 칸에 열기";

function formatSignedMillion(value: number): string {
  const prefix = value > 0 ? "+" : value < 0 ? MINUS : "";
  return `${prefix}${Math.abs(value).toLocaleString("ko-KR")}백만`;
}

function amountTone(value: number): string {
  const dir = direction(value);
  return dir === "up" ? "text-up" : dir === "down" ? "text-down" : "text-text-2";
}

function barFillClass(kind: "accent" | "signed", value: number): string {
  if (kind === "accent") return "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]";
  const dir = direction(value);
  if (dir === "up") return "bg-[color-mix(in_srgb,var(--up)_16%,transparent)]";
  if (dir === "down") return "bg-[color-mix(in_srgb,var(--down)_16%,transparent)]";
  return "";
}

function barWidthPct(value: number, maxAbs: number): number {
  if (maxAbs <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((Math.abs(value) / maxAbs) * 100)));
}

function renderNameContent(row: ScreenerRow, showNewBadge: boolean) {
  return showNewBadge ? (
    <span className="flex min-w-0 items-center gap-1">
      <SymbolName name={row.name} code={row.symbol} />
      <span data-new-badge className="scr-new-badge">신규</span>
    </span>
  ) : (
    <SymbolName name={row.name} code={row.symbol} />
  );
}

function renderPriceContent(row: ScreenerRow, asOf: ScreenerResult["asOf"]) {
  return (
    <PriceText>
      <span
        className="inline-flex flex-row-reverse items-center gap-0.5"
        title={`최신 일봉 ${row.latestBarDate}${row.provisional ? " · 당일 요약 잠정" : ""}`}
      >
        {formatPrice(row.close, false)}
        {row.provisional && <span aria-label="잠정" className="text-warning">*</span>}
        {row.latestBarDate !== asOf && <span role="img" aria-label={`최신 일봉 ${row.latestBarDate.slice(5)}`} className="mr-0.5 inline-flex text-text-3"><ClockIcon /></span>}
      </span>
    </PriceText>
  );
}

function renderRateContent(row: ScreenerRow) {
  return row.changeRate === null ? (
    <span className="block text-right text-row-sub text-text-3">—</span>
  ) : (
    <RateBadge direction={direction(row.changeRate)}>{formatPercent(row.changeRate)}</RateBadge>
  );
}

function renderExtraContent(
  col: ScreenerExtraColumn,
  row: ScreenerRow,
  screen: Screen,
  asOf: ScreenerResult["asOf"],
  showBars: boolean,
  maxes: ColumnMaxes,
  withTitle = false,
) {
  if (col === "tradedMillionWon") {
    const val = row.tradedMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.traded > 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("accent", val)}`} style={{ width: `${barWidthPct(val, maxes.traded)}%` }} />
        )}
        <span className="relative text-text-2">{formatMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "programNetMillionWon") {
    const val = row.programNetMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span title={withTitle ? formatSignedMillion(val) : undefined} className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.program > 0 && val !== 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("signed", val)}`} style={{ width: `${barWidthPct(val, maxes.program)}%` }} />
        )}
        <span className={`relative font-[500] ${amountTone(val)}`}>{formatSignedMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "whaleNetMillionWon") {
    const val = row.whaleNetMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span title={withTitle ? formatSignedMillion(val) : undefined} className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.whale > 0 && val !== 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("signed", val)}`} style={{ width: `${barWidthPct(val, maxes.whale)}%` }} />
        )}
        <span className={`relative font-[500] ${amountTone(val)}`}>{formatSignedMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "viCount") {
    return row.viCount === undefined ? <span className="text-text-3">—</span> : <span className="text-text-2">{`${row.viCount.toLocaleString("ko-KR")}회`}</span>;
  }
  const matched = matchedDateText(screen, row.matchedDate, asOf, row.matchedAt);
  return (
    <span title={withTitle ? matched.text : undefined} className={matched.current ? "font-[600] text-accent" : "text-text-3"}>
      {matched.text}
    </span>
  );
}

export interface KeyboardFocusRequest {
  code: SymbolCode;
  seq: number;
}

const PHONE_ROW_HEIGHT = 48;
const FIRST_PAINT_HEIGHT = 600;
const VIRTUAL_OVERSCAN = 12;

interface ColumnMaxes {
  readonly traded: number;
  readonly program: number;
  readonly whale: number;
}

interface ResultRowProps {
  readonly windowId: WindowId | null;
  readonly row: ScreenerRow;
  readonly rowIndex: number;
  readonly active: boolean;
  readonly menuOpen: boolean;
  readonly desktop: boolean;
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly lastIndex: number;
  readonly activeExtra: readonly ScreenerExtraColumn[];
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
  rowIndex,
  active,
  menuOpen,
  desktop,
  screen,
  asOf,
  lastIndex,
  activeExtra,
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
  const rowShadow = rowIndex > 0 ? "shadow-[inset_0_1px_0_var(--line-subtle)]" : "";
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
      className={`${LIST_ROW_HEIGHT} scroll-mt-7 cursor-pointer phone:h-12 ${listRowFill(active)} ${diffClass} ${rowShadow}`}
    >
      <td className="pl-3">
        <button
          type="button"
          data-chart-control
          data-result-row
          aria-current={active || undefined}
          className="block w-full min-w-0 text-left outline-none"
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
      </td>
      <td
        data-flash={closeFlash ?? undefined}
        data-flash-turn={closeFlash !== null ? flashTurn : undefined}
        className={`${CELL_AFTER_FIRST} ${closeFlash !== null ? "scr-cell-flash" : ""}`}
      >
        {renderPriceContent(row, asOf)}
      </td>
      <td
        data-flash={changeRateFlash ?? undefined}
        data-flash-turn={changeRateFlash !== null ? flashTurn : undefined}
        className={`${CELL_AFTER_FIRST} ${lastIndex === 2 ? "pr-3" : ""} ${changeRateFlash !== null ? "scr-cell-flash" : ""}`}
      >
        {renderRateContent(row)}
      </td>
      {activeExtra.map((col, extraIdx) => {
        const pad = `${CELL_AFTER_FIRST} ${extraIdx === activeExtra.length - 1 ? "pr-3" : ""}`;
        if (col === "tradedMillionWon") {
          return (
            <td key={col} className={`${pad} text-right text-row`}>
              {renderExtraContent(col, row, screen, asOf, showBars, maxes)}
            </td>
          );
        }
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
        if (col === "viCount") {
          return (
            <td key={col} className={`${pad} text-right text-row text-text-2`}>
              {renderExtraContent(col, row, screen, asOf, showBars, maxes)}
            </td>
          );
        }
        const matched = matchedDateText(screen, row.matchedDate, asOf, row.matchedAt);
        return (
          <td key={col} title={matched.text} className={`${pad} truncate text-right ${row.matchedAt !== undefined ? "text-row-sub" : "text-row"} ${matched.current ? "font-[600] text-accent" : "text-text-3"}`}>
            {matched.text}
          </td>
        );
      })}
    </tr>
  );
});

interface Props {
  windowId?: WindowId | null;
  phone?: boolean;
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
  onSort(sort: ResultSort): void;
  onSelect(code: SymbolCode): void;
  onOpenInCell(code: SymbolCode): void;
}

export const ResultTable = memo(function ResultTable({
  windowId = null,
  phone = false,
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
  onSort,
  onSelect,
  onOpenInCell,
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
  const phoneDensity = usePhoneShellStore((s) => s.density);
  const phoneRowHeight = PHONE_DENSITY_HEIGHT[phoneDensity];
  const desktopRowHeight = listRowHeightPx(density);
  const [menu, setMenu] = useState<ResultMenuState | null>(null);
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const showBars = useScreenerStore((s) => s.showBars);
  const [viewport, setViewport] = useState(() => ({
    top: 0,
    height: FIRST_PAINT_HEIGHT,
    rowHeight: phone ? phoneRowHeight : desktop ? desktopRowHeight : PHONE_ROW_HEIGHT,
  }));

  const resolveScroller = useCallback((): HTMLElement | null => {
    if (scrollerRef?.current) return scrollerRef.current;
    return table.current?.closest<HTMLElement>("[data-screener-scroll]") ?? null;
  }, [scrollerRef]);

  const measureViewport = useCallback(() => {
    const scroller = resolveScroller();
    const rowHeight = phone
      ? phoneRowHeight
      : desktop
        ? (scroller ? parseFloat(getComputedStyle(scroller).getPropertyValue("--row-h")) : 0) || desktopRowHeight
        : PHONE_ROW_HEIGHT;
    if (!scroller) {
      setViewport((prev) => (prev.rowHeight === rowHeight ? prev : { ...prev, rowHeight }));
      return;
    }
    const top = Math.floor(Math.max(0, scroller.scrollTop) / rowHeight) * rowHeight;
    const height = scroller.clientHeight > 0 ? scroller.clientHeight : FIRST_PAINT_HEIGHT;
    setViewport((prev) => (prev.top === top && prev.height === height && prev.rowHeight === rowHeight ? prev : { top, height, rowHeight }));
  }, [phone, phoneRowHeight, desktop, desktopRowHeight, resolveScroller]);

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
    setMenu({ code, kind: "actions", x, y, restoreFocus });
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
    const headHeight = root?.tHead?.getBoundingClientRect().height ?? 28;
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
    if (!selected || phone) return;
    const root = table.current;
    const shouldFocus = Boolean(root && document.activeElement?.closest("tbody") === root.tBodies[0]);
    if (shouldFocus) focusedCodeRef.current = selected;
    revealCode(selected, shouldFocus);
  }, [selected, revealCode, phone]);

  useLayoutEffect(() => {
    if (!phone || !selected) return;
    const scroller = resolveScroller();
    if (!scroller) return;
    const row = scroller.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(selected)}"]`);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      return;
    }
    const index = rows.findIndex((candidate) => candidate.symbol === selected);
    if (index >= 0) {
      scroller.scrollTop = Math.max(0, index * viewport.rowHeight - Math.floor(scroller.clientHeight / 2));
      measureViewport();
    }
  }, [phone, selected, resolveScroller, rows, viewport.rowHeight, measureViewport]);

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
  const activeExtra = fittedExtra ?? computedExtra;
  const isMinuteResult = hasMinuteConditions(screen) || rows.some((row) => row.matchedAt !== undefined);
  const asOfYear = asOf.slice(0, 4);
  const hasPrevYearMinute = useMemo(
    () => rows.some((row) => row.matchedAt !== undefined && kstDateFromUnix(row.matchedAt).slice(0, 4) !== asOfYear),
    [rows, asOfYear],
  );
  const columns: { key: ResultSortKey; label: string }[] = useMemo(
    () => [
      ...BASE_COLUMNS,
      ...activeExtra.map((key) => ({ key, label: key === "matchedDate" && isMinuteResult ? "기준 봉" : SCREENER_COLUMN_LABEL[key] })),
    ],
    [activeExtra, isMinuteResult],
  );
  const maxes = useMemo<ColumnMaxes>(() => {
    let traded = 0;
    let program = 0;
    let whale = 0;
    for (const row of rows) {
      if (row.tradedMillionWon !== undefined && row.tradedMillionWon > traded) traded = row.tradedMillionWon;
      if (row.programNetMillionWon !== undefined && Math.abs(row.programNetMillionWon) > program) program = Math.abs(row.programNetMillionWon);
      if (row.whaleNetMillionWon !== undefined && Math.abs(row.whaleNetMillionWon) > whale) whale = Math.abs(row.whaleNetMillionWon);
    }
    return { traded, program, whale };
  }, [rows]);

  const phoneColumns = useMemo<readonly [PhoneTableColumn<ScreenerRow, ResultSortKey>, ...PhoneTableColumn<ScreenerRow, ResultSortKey>[]]>(() => {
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
      render: (row) => renderPriceContent(row, asOf),
    };
    const rateCol: PhoneTableColumn<ScreenerRow, ResultSortKey> = {
      key: "changeRate",
      label: "등락률",
      align: "right",
      numeric: true,
      sortable: true,
      render: (row) => renderRateContent(row),
    };
    const extraCols: PhoneTableColumn<ScreenerRow, ResultSortKey>[] = activeExtra.map((col) => ({
      key: col,
      label: col === "matchedDate" && isMinuteResult ? "기준 봉" : SCREENER_COLUMN_LABEL[col],
      align: "right",
      numeric: true,
      sortable: true,
      render: (row) => renderExtraContent(col, row, screen, asOf, showBars, maxes, true),
    }));
    return [nameCol, priceCol, rateCol, ...extraCols];
  }, [activeExtra, asOf, diff, isMinuteResult, maxes, screen, showBars]);

  const showExitedBar = Boolean(diff && diff.exitedCount > 0 && onPurgeExited);

  if (phone) {
    const rawPhoneRange = visibleRowRange(
      viewport.top,
      viewport.height,
      rows.length,
      phoneRowHeight,
      PHONE_VIRTUAL_OVERSCAN,
    );
    const phoneEnd = Math.min(rawPhoneRange.end, rawPhoneRange.start + PHONE_VIRTUAL_MAX_ROWS);
    const phoneTopSpacer = rawPhoneRange.start * phoneRowHeight;
    const phoneBottomSpacer = Math.max(0, rows.length - phoneEnd) * phoneRowHeight;
    const phoneVisibleRows = rows.slice(rawPhoneRange.start, phoneEnd);
    return (
      <div data-phone-screener-table="true">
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
        {phoneTopSpacer > 0 && <div aria-hidden="true" style={{ height: phoneTopSpacer }} />}
        <PhoneTable
          columns={phoneColumns}
          rows={phoneVisibleRows}
          getRowKey={(row) => row.symbol}
          density={phoneDensity}
          sort={{ key: sort.key, direction: sort.descending ? "desc" : "asc" }}
          onSortChange={(next) => onSort({ key: next.key, descending: next.direction === "desc" })}
          onRowClick={(row) => onSelect(row.symbol)}
          activeRowKey={selected}
          ariaLabel={`${screen.name} 결과`}
        />
        {phoneBottomSpacer > 0 && <div aria-hidden="true" style={{ height: phoneBottomSpacer }} />}
      </div>
    );
  }

  const range = visibleRowRange(viewport.top, viewport.height, rows.length, viewport.rowHeight, VIRTUAL_OVERSCAN);
  const topSpacerHeight = range.start * viewport.rowHeight;
  const bottomSpacerHeight = (rows.length - range.end) * viewport.rowHeight;
  const visibleRows = rows.slice(range.start, range.end);

  const lastIndex = columns.length - 1;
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
      <col />
      <col style={{ width: LIST_PRICE_WIDTH + LIST_COLUMN_GAP }} />
      <col style={{ width: LIST_RATE_WIDTH + LIST_COLUMN_GAP + (lastIndex === 2 ? LIST_EDGE : 0) }} />
      {activeExtra.map((col, extraIdx) => (
        <col
          key={col}
          style={{ width: screenerColumnWidth(col, isMinuteResult, hasPrevYearMinute) + LIST_COLUMN_GAP + (extraIdx === activeExtra.length - 1 ? LIST_EDGE : 0) }}
        />
      ))}
    </colgroup>
    <thead className={`sticky top-0 z-10 border-b border-line bg-[color-mix(in_srgb,var(--raised)_45%,var(--surface))] ${LIST_HEAD}`}>
      <tr title={RESULT_KEYS_HINT}>
      {columns.map(({ key, label }, index) => (
        <th key={key} scope="col" aria-sort={sort.key === key ? sort.descending ? "descending" : "ascending" : "none"} className={`h-[var(--win-colhead-h)] font-normal ${index === 0 ? "pl-3" : index === lastIndex ? `${CELL_AFTER_FIRST} pr-3` : CELL_AFTER_FIRST}`}>
          <button
            type="button"
            data-chart-control
            aria-label={`${label} 순으로 정렬`}
            onClick={() => onSort(nextSort(sort, key))}
            className={`-mx-1 flex h-[var(--ctl-xs)] w-[calc(100%+var(--size-8))] items-center gap-1 rounded-s px-1 hover:bg-[var(--hover)] hover:text-text ${index === 0 ? "" : "justify-end"} ${sort.key === key ? "font-[600] text-accent" : ""}`}
          >
            {label}{sort.key === key && <SortIcon dir={sort.descending ? "down" : "up"} />}
          </button>
        </th>
      ))}
      </tr>
      {showExitedBar && diff && onPurgeExited && (
        <tr data-exited-bar className="scr-diff-bar">
          <td colSpan={columns.length} className="px-3 py-1">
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
    </thead>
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
      {topSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: topSpacerHeight }}><td colSpan={columns.length} className="p-0" /></tr>}
      {visibleRows.map((row, offset) => {
        const rowIndex = range.start + offset;
        const tracked = diff?.entries.get(row.symbol);
        const diffKind = tracked?.status.kind ?? "active";
        const showNewBadge = diffKind === "entered" && (diff?.showNewBadge ?? true);
        const closeFlash = tracked?.flash?.close ?? null;
        const changeRateFlash = tracked?.flash?.changeRate ?? null;
        const flashTurn = tracked?.flash ? String(tracked.flash.seq % 2) : undefined;
        return (
          <ResultRow
            key={row.symbol}
            windowId={windowId}
            row={row}
            rowIndex={rowIndex}
            active={row.symbol === selected}
            menuOpen={menu?.code === row.symbol}
            desktop={desktop}
            screen={screen}
            asOf={asOf}
            lastIndex={lastIndex}
            activeExtra={activeExtra}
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
      {bottomSpacerHeight > 0 && <tr aria-hidden="true" style={{ height: bottomSpacerHeight }}><td colSpan={columns.length} className="p-0" /></tr>}
    </tbody>
  </table>
  {menu && menuRow && <ResultRowMenu row={menuRow} menu={menu} root={table} focusTarget={menuFocusRef} onOpen={() => onOpenInCell(menu.code)}
    onWatchlists={() => setMenu({ ...menu, kind: "watchlists" })}
    onBack={() => setMenu({ ...menu, kind: "actions" })}
    onClose={() => setMenu((current) => current === menu ? null : current)} />}
  </>;
});
