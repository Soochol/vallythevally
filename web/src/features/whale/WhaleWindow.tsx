import { WindowHeadOr, WindowHeadState } from "../workspace/windowHeadSlot";
import { useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, memo, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { WhaleSide } from "../../api/generated/WhaleSide";
import { symbolInfoQuery, useSymbolInfos } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { WHALE_THRESHOLDS, isWhaleMinWon, type WhaleMinWon, whaleThresholdLabel } from "../../layout/windows/whaleThreshold";
import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";
import { formatPercent } from "../../lib/format";
import { formatWonShort } from "../../lib/won";
import { listRowHeightPx, pairRowHeightPx } from "../../persist/density";
import { touchWindow } from "../../stores/activeWindow";
import { useFeedLink } from "../../stores/kiwoomLink";
import { isFollowsWindow, useLayoutStore, watchedSymbol } from "../../stores/layout";
import { whaleBook } from "../../stores/realtime";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useUiStore, useWhaleMinWon } from "../../stores/ui";
import { useWatchQuote } from "../../stores/watchQuote";
import type { WhaleBookSnapshot } from "../../stores/whaleBook";
import { type ListRowAction, listRowAction, useListKeyNav } from "../list/listKeys";
import { SymbolMark } from "../list/SymbolMark";
import { useRowGlide } from "../list/useRowGlide";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { EmptyState, Skeleton } from "../overlay/State";
import { linkUserText } from "../status/linkText";
import { Badge } from "../ui/Badge";
import { SortHead, TableHead } from "../ui/ColHead";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { RadioMenu } from "../menu/RadioMenu";
import { ChevronIcon, CloseIcon } from "../../ui/icons";
import { useLiveGate, useWindowVisible } from "../workspace/windowVisibility";
import { useWhaleFlow, useWhaleLines } from "./useWhaleFlow";
import { WhaleDayBars } from "./WhaleDayBars";
import { LIST_COLUMN_GAP, LIST_LINE_MIN, LIST_LINE_WIDTH } from "../../layout/listMetrics";
import { WhaleDayLine } from "./WhaleDayLine";
import { daysInARow, LASTING_DAYS, PERIOD_MINUTES, recentWonOf, type WhaleFlow, type WhalePeriod } from "./whaleFlow";
import type { WhaleLines } from "./whaleLine";
import { nextWhaleRow, useOrderHold, type WhaleRowRef, whaleRowIndex } from "./whaleKeys";
import { formatWhaleTime, rankWhales, type WhaleRankLens, type WhaleRankRow, type WhaleRankSide, whaleRankRow, whaleRowsInOrder, type WhaleRankSort } from "./whaleModel";
import { WhaleRowMenu, type WhaleMenuState } from "./WhaleRowMenu";
import { useWhaleQuoteLease } from "./whaleQuoteLease";
import "./whale.css";

const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);
const LASTING_BUTTON_MIN_WIDTH_PX = 340;
const LINE_SHOWN_FROM_PX = 280;
const LINE_TIGHT_PX = 294;
const TRADE_NET_MIN_WIDTH_PX = 420;
const NO_RANKS: readonly WhaleRankRow[] = [];
const NO_SYMBOLS: readonly SymbolCode[] = [];
const WHALE_DAYS = 7;
const NO_DAYS: WhaleFlow["earlierDays"] = [];
const NO_WONS: readonly number[] = [];
const KEY_SHORTCUTS = "ArrowUp ArrowDown Home End Shift+F10";

const THRESHOLD_OPTIONS = WHALE_THRESHOLDS.map((threshold) => ({ value: String(threshold.minWon), label: `${threshold.label} 이상` }));

type WhaleTab = WhaleSide | "trades";

const TAB_OPTIONS: readonly SegmentedOption<WhaleTab>[] = [
  { value: "buy", label: "순매수" },
  { value: "sell", label: "순매도" },
  { value: "trades", label: "체결" },
];

const PERIOD_OPTIONS: readonly SegmentedOption<WhalePeriod>[] = [
  { value: "day", label: "하루" },
  { value: "hour", label: "1시간" },
  { value: "tenMinutes", label: "10분" },
];

const signTone = (value: number): string => (value > 0 ? "wh-up" : value < 0 ? "wh-down" : "");

function useSelectedSymbol(id: WindowId, picked: WhaleRowRef | null): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => {
    const link = s.layout.windows.find((w) => w.id === id)?.link ?? null;
    const hasFollower = link !== null && s.layout.windows.some((w) => w.link === link && isFollowsWindow(w));
    return hasFollower ? watchedSymbol(s.layout, id, activeCell, s.groupSymbols) : (picked?.symbol ?? null);
  });
}

function useWhaleSnapshot(): WhaleBookSnapshot {
  const live = useLiveGate();
  const lastLive = useRef<WhaleBookSnapshot | null>(null);
  return useSyncExternalStore(live ? subscribeWhaleBook : NOOP_SUBSCRIBE, () => {
    if (!live && lastLive.current !== null) return lastLive.current;
    lastLive.current = whaleBook.getSnapshot();
    return lastLive.current;
  });
}

type RowMark = "selected" | "related" | null;

interface RowProps extends WhaleRowRef {
  readonly name: string | undefined;
  readonly mark: RowMark;
  readonly menuOpen: boolean;
  readonly dimmed: boolean;
  readonly windowId: WindowId;
  readonly onSelect: (row: WhaleRowRef) => void;
}

function SymbolRow({ symbol, eventId, name, mark, menuOpen, dimmed, windowId, onSelect, children }: RowProps & { children: ReactNode }) {
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect({ symbol, eventId });
  };
  return (
    <tr
      tabIndex={-1}
      data-symbol={symbol}
      data-event={eventId ?? undefined}
      data-menu-open={menuOpen ? "" : undefined}
      data-dimmed={dimmed ? "" : undefined}
      data-selected={mark === "selected" ? "" : undefined}
      data-related={mark === "related" ? "" : undefined}
      aria-current={mark === "selected" ? "true" : undefined}
      {...symbolDragProps({ code: symbol, name: name ?? symbol, sourceWindow: windowId })}
      onClick={() => onSelect({ symbol, eventId })}
      onKeyDown={onKeyDown}
    >
      {children}
    </tr>
  );
}

function DayRate({ symbol, cell: Cell }: { symbol: SymbolCode; cell: "td" | "small" }) {
  const rate = tradedQuoteOf(useWatchQuote(symbol))?.changeRate;
  const known = rate !== undefined && Number.isFinite(rate);
  return <Cell className={`wh-num ${known ? signTone(rate) : "wh-sub"}`} data-testid="whale-rate">{known ? formatPercent(rate) : "—"}</Cell>;
}

function RankNote({ side, period, netWon, dayWon, buyCount, sellCount, inARow, dayCount }: {
  side: WhaleRankSide;
  period: WhalePeriod;
  netWon: number;
  dayWon: number;
  buyCount: number;
  sellCount: number;
  inARow: number;
  dayCount: number;
}) {
  if (period !== "day") {
    const turned = netWon * dayWon < 0;
    const hint = turned ? `하루로는 ${dayWon > 0 ? "순매수" : "순매도"}인데 최근에는 반대입니다` : undefined;
    return <small className={turned ? signTone(dayWon) : undefined} data-testid="whale-note" title={hint} data-hover-tooltip={hint && ""}>하루 {formatWonShort(dayWon, true)}</small>;
  }
  const lasting = inARow >= LASTING_DAYS;
  return (
    <small className={lasting ? "wh-lasting" : undefined} data-side={side} data-testid="whale-note" title={`매수 ${buyCount.toLocaleString("ko-KR")}건 · 매도 ${sellCount.toLocaleString("ko-KR")}건`} data-hover-tooltip="">
      {lasting ? (inARow === dayCount && dayCount === WHALE_DAYS ? `${inARow}일 내내` : `${inARow}일째`) : `${(buyCount + sellCount).toLocaleString("ko-KR")}건`}
    </small>
  );
}

const RankRow = memo(function RankRow({
  side,
  period,
  netWon,
  dayWon,
  buyCount,
  sellCount,
  countsOnly,
  days,
  earlierNetWon,
  lines,
  showDays,
  showLine,
  ...row
}: RowProps & {
  side: WhaleRankSide;
  period: WhalePeriod;
  netWon: number;
  dayWon: number;
  buyCount: number;
  sellCount: number;
  countsOnly: boolean;
  days: WhaleFlow["earlierDays"];
  earlierNetWon: readonly number[] | undefined;
  lines: WhaleLines | null;
  showDays: boolean;
  showLine: boolean;
}) {
  const inARow = countsOnly || earlierNetWon === undefined ? 0 : daysInARow(earlierNetWon, dayWon, side);
  return (
    <SymbolRow {...row}>
      <td className="wh-mark"><SymbolMark code={row.symbol} name={row.name ?? row.symbol} /></td>
      <td className="wh-stock">
        <b className="wh-name">{row.name ?? "—"}</b>
        <DayRate symbol={row.symbol} cell="small" />
      </td>
      {showDays && <td className="wh-picture"><WhaleDayBars days={days} earlierNetWon={earlierNetWon} todayWon={dayWon} /></td>}
      {showLine && <td className="wh-picture"><WhaleDayLine lines={lines} netWon={lines?.bySymbol.get(row.symbol)} liveWon={dayWon} recentMinutes={period === "day" ? null : PERIOD_MINUTES[period]} /></td>}
      <td className="wh-num wh-amount" colSpan={2}>
        <b className={`wh-net ${signTone(netWon)}`} data-testid="whale-net">{formatWonShort(netWon, true)}</b>
        <RankNote side={side} period={period} netWon={netWon} dayWon={dayWon} buyCount={buyCount} sellCount={sellCount} inARow={inARow} dayCount={days.length + 1} />
      </td>
    </SymbolRow>
  );
});

const TradeRow = memo(function TradeRow({
  at,
  side,
  amountWon,
  netWon,
  showNet,
  compactTime,
  ...row
}: RowProps & {
  at: number;
  side: WhaleSide;
  amountWon: number;
  netWon: number | null;
  showNet: boolean;
  compactTime: boolean;
}) {
  return (
    <SymbolRow {...row}>
      <td className="wh-sub">{formatWhaleTime(at, compactTime)}</td>
      <td className="wh-name">{row.name ?? "—"}</td>
      <DayRate symbol={row.symbol} cell="td" />
      <td className={`wh-num ${side === "buy" ? "wh-up" : "wh-down"}`}>{formatWonShort(side === "buy" ? amountWon : -amountWon, true)}</td>
      {showNet && <td className={`wh-num wh-net ${signTone(netWon ?? 0)}`} data-testid="whale-net">{netWon === null ? "—" : formatWonShort(netWon, true)}</td>}
    </SymbolRow>
  );
});

function emptyRowsTitle(tab: WhaleTab, minWon: WhaleMinWon, lastingOnly: boolean): string {
  if (tab !== "trades" && lastingOnly) return `${LASTING_DAYS}일 이상 이어진 종목이 없습니다`;
  if (tab === "buy") return "순매수 종목이 없습니다";
  if (tab === "sell") return "순매도 종목이 없습니다";
  return `${whaleThresholdLabel(minWon)} 이상 체결이 없습니다`;
}

function WhaleEmptyState({ snapshot, rowsTitle }: { snapshot: WhaleBookSnapshot; rowsTitle: string }) {
  const link = useFeedLink();
  const hasTrades = snapshot.events.length > 0 || snapshot.summaries.size > 0;
  if (snapshot.availability === "signed_out") {
    return (
      <EmptyState title="로그인하면 고래 체결을 볼 수 있습니다">
        <p>공용 시세 연결은 로그인 뒤 열립니다.</p>
      </EmptyState>
    );
  }
  if (snapshot.availability === "no_source") {
    return (
      <EmptyState title="고래 체결 원천이 연결되지 않았습니다">
        <p>이 시세 노드에는 공용 자료가 없습니다.</p>
      </EmptyState>
    );
  }
  if (link !== null && link.state !== "connected" && !hasTrades && snapshot.watchedCount === 0) {
    return <FeedConnectGate message={linkUserText(link)} />;
  }
  if (!snapshot.initialized) return <Skeleton label="고래 체결을 불러오는 중" rows={6} />;
  if (hasTrades) return <EmptyState title={rowsTitle} />;
  if (snapshot.availability === "ready" && snapshot.watchedCount === 0) return <EmptyState title="감시 중인 종목이 없습니다" />;
  return <EmptyState title="아직 고래 체결이 없습니다" />;
}

export function WhaleWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const windowVisible = useWindowVisible();
  const snapshot = useWhaleSnapshot();
  const minWon = useWhaleMinWon();
  const setWhaleMinWon = useUiStore((s) => s.setWhaleMinWon);
  const [tab, setTab] = useState<WhaleTab>("buy");
  const [sort, setSort] = useState<WhaleRankSort>("net");
  const [period, setPeriod] = useState<WhalePeriod>("day");
  const [lastingOnly, setLastingOnly] = useState(false);
  const [picked, setPicked] = useState<WhaleRowRef | null>(null);
  const [preview, setPreview] = useState<WhaleRowRef | null>(null);
  const awaitingRowFocus = useRef(false);
  const [onlySymbol, setOnlySymbol] = useState<SymbolCode | null>(null);
  const [menu, setMenu] = useState<WhaleMenuState | null>(null);
  const [previewsOnly, setPreviewsOnly] = useState(false);
  const menuFocusTarget = useRef<HTMLElement | null>(null);
  const awaitingListFocus = useRef(false);
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const thresholdRoot = useRef<HTMLSpanElement>(null);
  const loadedNames = useRef<Map<SymbolCode, string>>(new Map());

  const { events, summaries, epoch, availability } = snapshot;
  const ranked = tab !== "trades";
  const view = `${tab}:${sort}:${period}:${lastingOnly}:${minWon}:${epoch}:${onlySymbol ?? ""}`;
  const live = useLiveGate();
  const readable = live && ranked && snapshot.initialized && (availability === "ready" || availability === "interrupted");
  const { flow, failed: flowFailed } = useWhaleFlow(minWon, period !== "day", readable);
  const needsFlow = ranked && (period !== "day" || lastingOnly);
  const lens = useMemo<WhaleRankLens>(() => ({
    wonOf: period === "day" || flow === null ? undefined : (symbol) => recentWonOf(flow, period, symbol),
    keeps: lastingOnly && tab !== "trades" ? (row) => daysInARow(flow?.stocks.get(row.symbol)?.earlierNetWon ?? [], row.dayWon, tab) >= LASTING_DAYS : undefined,
  }), [flow, period, lastingOnly, tab]);
  const { symbols: heldSymbols, holdForPointer, releasePointer, holdForKeys, holdForMenu, releaseMenu } = useOrderHold(view);
  const ranks = useMemo(() => {
    if (tab === "trades" || (needsFlow && flow === null)) return NO_RANKS;
    return heldSymbols === null ? rankWhales(summaries, minWon, tab, sort, lens) : whaleRowsInOrder(summaries, minWon, heldSymbols, lens.wonOf);
  }, [summaries, minWon, tab, sort, heldSymbols, lens, needsFlow, flow]);
  const trades = useMemo(() => (tab === "trades" ? events.filter((ev) => ev.amountWon >= minWon && (onlySymbol === null || ev.symbol === onlySymbol)) : []), [events, minWon, tab, onlySymbol]);

  const rows = useMemo<readonly WhaleRowRef[]>(
    () => (tab === "trades"
      ? trades.map((ev) => ({ symbol: ev.symbol, eventId: ev.id }))
      : ranks.map((row) => ({ symbol: row.symbol, eventId: null }))),
    [tab, trades, ranks],
  );
  const linkedSymbol = useSelectedSymbol(id, picked);
  const selectedSymbol = preview?.symbol ?? linkedSymbol;
  const selectedIndex = whaleRowIndex(rows, preview ?? picked, selectedSymbol);

  const rowCount = rows.length;
  const windowed = useWindowedRows(rowCount, ranked ? pairRowHeightPx : listRowHeightPx);
  const { start, end } = windowed.range;
  const visibleRanks = ranks.slice(start, end);
  const visibleTrades = trades.slice(start, end);
  useWhaleQuoteLease(live ? rows.slice(start, end).map((row) => row.symbol) : NO_SYMBOLS);
  const showDays = windowed.width >= WINDOW_WIDTH_STEPS.W2;
  const showLine = windowed.width >= LINE_SHOWN_FROM_PX;
  const lineWidth = Math.max(LIST_LINE_MIN, Math.min(LIST_LINE_WIDTH, LIST_LINE_MIN + (windowed.width - LINE_TIGHT_PX) / 2));
  const visibleSymbols = visibleRanks.map((row) => row.symbol);
  const lines = useWhaleLines(minWon, visibleSymbols, readable && showLine);
  const table = useRef<HTMLTableElement>(null);
  useRowGlide(table, visibleSymbols, start, view);
  const compactTime = windowed.width < WINDOW_WIDTH_STEPS.W2;
  const showTradeNet = windowed.width >= TRADE_NET_MIN_WIDTH_PX;

  const { scroller, onScroll, rowHeight } = windowed;
  const empty = rowCount === 0;
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    onScroll();
  }, [tab, sort, period, lastingOnly, minWon, onlySymbol, empty, scroller, onScroll]);

  const symbolInfos = useSymbolInfos([...new Set([...visibleRanks, ...visibleTrades].map((row) => row.symbol))]);
  const nameByCode = useMemo(() => {
    const names = new Map(loadedNames.current);
    for (const item of symbolInfos) names.set(item.code, item.name);
    return names;
  }, [symbolInfos]);
  useEffect(() => {
    loadedNames.current = nameByCode;
  }, [nameByCode]);

  const selectRow = useCallback((row: WhaleRowRef) => {
    setPicked(row);
    const info = queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(row.symbol).queryKey);
    const { activeCell, showToast } = useSelectionStore.getState();
    const { notice } = useLayoutStore.getState().sendSymbol(id, activeCell, info ?? { code: row.symbol });
    if (notice) showToast(notice);
  }, [queryClient, id]);

  const holdCurrentOrder = () => {
    if (tab !== "trades") holdForKeys(ranks.map((row) => row.symbol));
  };

  const revealAndFocus = (row: WhaleRowRef) => {
    const box = scroller.current;
    if (!box) return;
    const top = rows.indexOf(row) * rowHeight;
    const room = box.clientHeight - (box.querySelector("thead")?.offsetHeight ?? 0);
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + rowHeight > box.scrollTop + room) box.scrollTop = top + rowHeight - room;
    onScroll();
    awaitingRowFocus.current = true;
  };

  useLayoutEffect(() => {
    if (!awaitingRowFocus.current) return;
    awaitingRowFocus.current = false;
    scroller.current?.querySelector<HTMLElement>("tbody tr[data-selected]")?.focus({ preventScroll: true });
  });

  useListKeyNav<WhaleRowRef, ListRowAction>({
    enabled: windowVisible,
    sender: id,
    scroller,
    resetKey: view,
    parseEvent: listRowAction,
    resolve: (action) => ({
      hasRows: rowCount > 0,
      next: nextWhaleRow(rows, action, selectedIndex, onlySymbol !== null),
      repeatable: action === "up" || action === "down",
    }),
    onPreview: (row) => {
      holdCurrentOrder();
      setPreview(row);
      revealAndFocus(row);
    },
    onCommit: (row, fromRepeat) => {
      holdCurrentOrder();
      setPreview(null);
      selectRow(row);
      if (!fromRepeat) revealAndFocus(row);
    },
    onCancelPreview: () => setPreview(null),
  });

  useLayoutEffect(() => {
    if (!awaitingListFocus.current) return;
    awaitingListFocus.current = false;
    scroller.current?.focus({ preventScroll: true });
  });

  const openMenuAt = (row: HTMLElement, x: number, y: number) => {
    const symbol = row.dataset.symbol!;
    row.focus({ preventScroll: true });
    menuFocusTarget.current = row;
    holdForMenu(ranks.map((rank) => rank.symbol));
    setMenu({ symbol, eventId: row.dataset.event === undefined ? null : Number(row.dataset.event), name: nameByCode.get(symbol) ?? symbol, x, y });
  };

  const closeMenu = () => {
    setMenu(null);
    setPreviewsOnly(false);
    releaseMenu();
  };

  const onRowContextMenu = (event: MouseEvent<HTMLElement>) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("tr[data-symbol]") : null;
    if (row === null) return;
    event.preventDefault();
    openMenuAt(row, event.clientX, event.clientY);
  };

  const onRowMenuKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("tr[data-symbol]") : null;
    const row = target ?? event.currentTarget.querySelector<HTMLElement>("tbody tr[data-selected]");
    if (row === null) return;
    event.preventDefault();
    const box = row.getBoundingClientRect();
    openMenuAt(row, box.x, box.bottom);
  };

  const showSymbol = (symbol: SymbolCode | null) => {
    awaitingListFocus.current = true;
    setTab("trades");
    setOnlySymbol(symbol);
  };

  const rowProps = (index: number): RowProps => {
    const { symbol, eventId } = rows[index]!;
    return {
      symbol,
      eventId,
      name: nameByCode.get(symbol),
      mark: index === selectedIndex ? "selected" : symbol === selectedSymbol ? "related" : null,
      menuOpen: menu !== null && menu.symbol === symbol && menu.eventId === eventId,
      dimmed: previewsOnly && menu !== null && menu.symbol !== symbol,
      windowId: id,
      onSelect: selectRow,
    };
  };

  const netWonOf = (symbol: SymbolCode): number | null => {
    const summary = summaries.get(symbol);
    return summary === undefined ? null : (whaleRankRow(summary, minWon)?.netWon ?? null);
  };

  const columnCount = ranked ? 4 + Number(showDays) + Number(showLine) : showTradeNet ? 5 : 4;
  const sideLabel = tab === "sell" ? "순매도" : "순매수";
  const reading = needsFlow && flow === null && snapshot.summaries.size > 0;
  const spacer = (height: number) => height > 0 && (
    <tr className="wh-spacer-row" aria-hidden="true">
      <td colSpan={columnCount} style={{ height }} />
    </tr>
  );

  return (
    <div className="wh-window" data-testid="whale-window" onFocusCapture={() => touchWindow(id)}>
      <WindowToolbar
        className="wh-toolbar"
        trailing={
          <><WindowHeadState windowId={id} text={`${whaleThresholdLabel(minWon)} 이상`} /><WindowHeadOr windowId={id} slot="inline"><span ref={thresholdRoot} className="wh-threshold-root">
            <TextButton
              className="wh-threshold"
              aria-label="고래 기준 금액"
              aria-haspopup="menu"
              expanded={thresholdOpen}
              data-testid="whale-threshold"
              onClick={() => setThresholdOpen((open) => !open)}
            >
              {whaleThresholdLabel(minWon)} 이상
              <ChevronIcon size={14} />
            </TextButton>
            {thresholdOpen && (
              <RadioMenu
                label="고래 기준"
                className="wh-threshold-menu"
                root={thresholdRoot}
                frame={{ title: "고래 기준" }}
                options={THRESHOLD_OPTIONS}
                value={String(minWon)}
                onChoose={(next) => {
                  const won = Number(next);
                  if (isWhaleMinWon(won)) setWhaleMinWon(won);
                  setThresholdOpen(false);
                }}
                onClose={() => setThresholdOpen(false)}
              />
            )}
          </span></WindowHeadOr></>
        }
      >
        <Segmented<WhaleTab>
          label="보기"
          variant="plain"
          size="sm"
          arrowKeys="horizontal"
          options={TAB_OPTIONS}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setSort("net");
            setOnlySymbol(null);
          }}
        />
        {onlySymbol !== null && (
          <TextButton pressed className="wh-only" aria-label={`${nameByCode.get(onlySymbol) ?? onlySymbol}만 보기`} onClick={() => showSymbol(null)}>
            <span>{nameByCode.get(onlySymbol) ?? onlySymbol}</span>
            <CloseIcon size={12} />
          </TextButton>
        )}
        {availability === "interrupted" && (
          <span className="wh-status" data-testid="whale-status-badge" role="status">
            <Badge tone="danger" size="xs" dot>자료 끊김</Badge>
          </span>
        )}
        {ranked && (
          <>
            {(lastingOnly || windowed.width >= LASTING_BUTTON_MIN_WIDTH_PX) && (
              <TextButton
                pressed={lastingOnly}
                className="wh-lasting-only"
                title={`${LASTING_DAYS}일 이상 계속 ${sideLabel}인 종목만`}
                data-hover-tooltip=""
                onClick={() => setLastingOnly((only) => !only)}
              >
                <span>이어진 종목</span>
              </TextButton>
            )}
            <Segmented<WhalePeriod>
              label="기간"
              className="wh-period"
              variant="plain"
              size="sm"
              arrowKeys="horizontal"
              options={PERIOD_OPTIONS}
              value={period}
              onChange={(next) => {
                setPeriod(next);
                setSort("net");
              }}
            />
          </>
        )}
      </WindowToolbar>

      <div
        ref={windowed.scroller}
        className="wh-body"
        onScroll={windowed.onScroll}
        onContextMenu={onRowContextMenu}
        onKeyDown={onRowMenuKey}
        {...(empty ? {} : { tabIndex: 0, role: "region", "aria-label": "고래 체결 목록", "aria-keyshortcuts": KEY_SHORTCUTS, "data-chart-control": "" })}
      >
        {empty ? (
          reading ? (flowFailed ? <EmptyState title="고래 체결 기록을 받지 못했습니다" /> : <Skeleton label="고래 체결 기록을 불러오는 중" rows={6} />)
            : <WhaleEmptyState snapshot={snapshot} rowsTitle={emptyRowsTitle(tab, minWon, lastingOnly)} />
        ) : (
          <div ref={windowed.list}>
            <table ref={table} className="wh-table" data-testid="whale-table" data-view={tab === "trades" ? "trades" : "rank"}>
              {tab === "trades" ? (
                <>
                  <colgroup>
                    <col className={compactTime ? "wh-col-time-short" : "wh-col-time"} />
                    <col />
                    <col className="wh-col-rate" />
                    <col className="wh-col-amount" />
                    {showTradeNet && <col className="wh-col-trade-net" />}
                  </colgroup>
                  <TableHead>
                    <tr>
                      <th scope="col">시각</th>
                      <th scope="col">종목</th>
                      <th scope="col" className="wh-num">당일 등락률</th>
                      <th scope="col" className="wh-num">체결금액</th>
                      {showTradeNet && <th scope="col" className="wh-num">당일 순매수</th>}
                    </tr>
                  </TableHead>
                  <tbody>
                    {spacer(windowed.spacing.paddingTop)}
                    {visibleTrades.map((ev, index) => (
                      <TradeRow
                        key={ev.id}
                        {...rowProps(start + index)}
                        at={ev.at}
                        side={ev.side}
                        amountWon={ev.amountWon}
                        netWon={netWonOf(ev.symbol)}
                        showNet={showTradeNet}
                        compactTime={compactTime}
                      />
                    ))}
                    {spacer(windowed.spacing.paddingBottom)}
                  </tbody>
                </>
              ) : (
                <>
                  <colgroup>
                    <col className="wh-col-mark" />
                    <col />
                    {showDays && <col className="wh-col-days" />}
                    {showLine && <col style={{ width: LIST_COLUMN_GAP + lineWidth }} />}
                    <col className="wh-col-count" />
                    <col className="wh-col-net" />
                  </colgroup>
                  <TableHead>
                    <tr>
                      <th scope="col" colSpan={2}>종목</th>
                      {showDays && <th scope="col">7일</th>}
                      {showLine && <th scope="col">오늘</th>}
                      {period === "day" ? (
                        <>
                          <SortHead className="wh-num" align="end" direction={sort === "count" ? "descending" : null} onSort={() => setSort("count")}>건수</SortHead>
                          <SortHead className="wh-num" align="end" direction={sort === "net" ? "descending" : null} onSort={() => setSort("net")}>{sideLabel}</SortHead>
                        </>
                      ) : <th scope="col" className="wh-num" colSpan={2}>{sideLabel}</th>}
                    </tr>
                  </TableHead>
                  <tbody
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse") holdForPointer(ranks.map((row) => row.symbol));
                    }}
                    onPointerLeave={releasePointer}
                  >
                    {spacer(windowed.spacing.paddingTop)}
                    {visibleRanks.map((row, index) => (
                      <RankRow
                        key={row.symbol}
                        {...rowProps(start + index)}
                        side={tab === "sell" ? "sell" : "buy"}
                        period={period}
                        netWon={row.netWon}
                        dayWon={row.dayWon}
                        buyCount={row.buyCount}
                        sellCount={row.sellCount}
                        countsOnly={sort === "count"}
                        days={flow?.earlierDays ?? NO_DAYS}
                        earlierNetWon={flow === null ? undefined : (flow.stocks.get(row.symbol)?.earlierNetWon ?? NO_WONS)}
                        lines={lines}
                        showDays={showDays}
                        showLine={showLine}
                      />
                    ))}
                    {spacer(windowed.spacing.paddingBottom)}
                  </tbody>
                </>
              )}
            </table>
          </div>
        )}
      </div>
      {menu !== null && (
        <WhaleRowMenu
          menu={menu}
          filtered={onlySymbol !== null}
          root={scroller}
          focusTarget={menuFocusTarget}
          onShowOnly={() => showSymbol(menu.symbol)}
          onShowAll={() => showSymbol(null)}
          onPreview={setPreviewsOnly}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
