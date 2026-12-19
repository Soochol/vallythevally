import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { useFrameFold } from "../../lib/useFrameFold";
import { useMarketSourceRevision } from "../../stores/kiwoomLink";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { marketSocket } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../api/serverClock";
import { resolveReplayPreviousClose } from "../book-replay/replay";
import { useProgramReplay } from "../book-replay/useProgramReplay";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { formatMonthDay, kstDateOf } from "../brokers/history";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { NO_SYMBOL_DATA_EDGE } from "../../lib/historyEdge";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { MarketSymbolName, useDayQuote } from "../market-window/MarketHead";
import { useShownRejection } from "../market-window/feedStatus";
import { MarketFeedStatusBar } from "../market-window/MarketStatusBar";
import { priceTone } from "../market-window/PriceLadder";
import { MAX_SPARK_POINTS, TrendSpark } from "../market-window/TrendSpark";
import { formatQuantity, withSign } from "../market-window/format";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { ErrorState, EmptyState, Skeleton } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import { ColHead } from "../ui/ColHead";
import { FigureButton, TextButton, WindowSummary, WindowToolbar } from "../ui/WindowRows";
import { LOAD_AHEAD_ROWS } from "../../feed/tradeTape";
import { boldKeys, type ColumnWidths, EMPTY_PROGRAM_LIVE, eokFromMillionWon, formatEokAmount, historyRows, isHistoryFresherThanLive, keepProgramHistory, nonZeroChangeLines, type ProgramLine, type ProgramLiveState, type ProgramOlderBottom, type ProgramRow, reduceProgramLive, rowsOf, trendSparkPoints, widestSoFar, withOlderPoints } from "./program";
import { useOlderProgram } from "./useOlderProgram";

const CLOCK_TICK_MS = 60_000;
const PROGRAM_HISTORY_STALE_MS = 15_000;
const PROGRAM_HISTORY_GC_MS = 5 * 60_000;
const quantityFormat = new Intl.NumberFormat("ko-KR");

interface ProgramLiveHeld {
  readonly live: ProgramLiveState;
  readonly shownUntilHistory: ProgramLiveState | null;
}

const EMPTY_PROGRAM_HELD: ProgramLiveHeld = { live: EMPTY_PROGRAM_LIVE, shownUntilHistory: null };

function useLiveProgram(code: SymbolCode, today: string, sourceRevision: number, active: boolean) {
  const [held, foldHeld] = useFrameFold<ProgramLiveHeld>(() => EMPTY_PROGRAM_HELD);
  const fold = useCallback((change: (state: ProgramLiveState) => ProgramLiveState) => foldHeld((state) => ({ ...state, live: change(state.live) })), [foldHeld]);
  const showFreshLive = useCallback(() => foldHeld((state) => (state.shownUntilHistory === null ? state : { ...state, shownUntilHistory: null })), [foldHeld]);
  const [rejected, setRejected] = useState<SubErrorCode | null>(null);
  const resetKey = useRef(`${code}:${today}:${sourceRevision}`);
  const wasActive = useRef(active);
  useEffect(() => {
    const key = `${code}:${today}:${sourceRevision}`;
    if (resetKey.current !== key) {
      resetKey.current = key;
      foldHeld(() => EMPTY_PROGRAM_HELD);
      setRejected(null);
    }
    if (!active) {
      wasActive.current = false;
      return;
    }
    if (!wasActive.current) {
      wasActive.current = true;
      foldHeld((state) => ({ live: EMPTY_PROGRAM_LIVE, shownUntilHistory: state.shownUntilHistory ?? state.live }));
      setRejected(null);
    }
    const stopFeed = marketSocket.subscribeFeed({ symbol: code, kind: "program" }, (m) => {
      if (m.type === "feed_program") {
        if (kstDateOf(m.row.t * 1000) !== today) return;
        fold((state) => reduceProgramLive(state, { type: "row", row: m.row }));
      } else if (m.type === "feed_subscribed" || m.type === "resync") {
        setRejected(null);
      } else if (m.type === "sub_error") {
        setRejected(m.code);
      }
    });
    return () => {
      stopFeed();
    };
  }, [code, today, sourceRevision, active, fold, foldHeld]);
  return { live: held.shownUntilHistory ?? held.live, rejected, showFreshLive };
}

const priceText = (row: ProgramRow): string => (row.price === null ? "—" : formatPrice(row.price, false));
const changeText = (row: ProgramRow): string => withSign(row.netQtyChange, quantityFormat.format(Math.abs(row.netQtyChange)));

function useWidestColumns(rows: readonly ProgramRow[]): ColumnWidths {
  const widest = useRef<ColumnWidths>([0, 0, 0]);
  return useMemo(() => {
    let next = widest.current;
    for (const row of rows) next = widestSoFar(next, [row.time, priceText(row), changeText(row)]);
    widest.current = next;
    return next;
  }, [rows]);
}

const Summary = memo(function Summary({ windowId, code, latest, trend, fallbackDate, collapsed }: { windowId: WindowId; code: SymbolCode; latest: ProgramRow | undefined; trend: readonly number[]; fallbackDate: string | null; collapsed: boolean }) {
  const [unit, setUnit] = useState<"qty" | "amount">("qty");
  const net = latest?.netQty ?? 0;
  const amount = eokFromMillionWon(latest?.netAmountMillionWon ?? 0);
  const direction = net > 0 ? "up" : net < 0 ? "down" : "flat";
  const amountDirection = amount > 0 ? "up" : amount < 0 ? "down" : undefined;
  const showAmount = unit === "amount";
  const valueTone = showAmount ? amountDirection : (direction === "flat" ? undefined : direction);
  const points = useMemo(() => trendSparkPoints(trend, MAX_SPARK_POINTS), [trend]);
  const buy = latest?.buyQty ?? 0;
  const sell = latest?.sellQty ?? 0;
  const netText = withSign(net, formatQuantity(Math.abs(net)));
  const amountText = withSign(amount, formatEokAmount(Math.abs(amount)));
  const fallbackLabel = fallbackDate === null ? null : formatMonthDay(fallbackDate);
  const fallbackBadge = fallbackLabel !== null && (
    <span className="pg-date" data-testid="program-fallback-date" title={`${fallbackLabel} 마감`}>
      {fallbackLabel}<span className="pg-date-suffix"> 마감</span>
    </span>
  );
  const trendSpark = <TrendSpark points={points} direction={direction} label="순매수 누적 추이" testId="program-trend" />;
  return (
    <>
      {!collapsed && (
        <WindowToolbar
          className="pg-toolbar"
          trailing={
            <>
              {fallbackBadge}
              {trendSpark}
            </>
          }
        >
          <MarketSymbolName windowId={windowId} code={code} />
        </WindowToolbar>
      )}
      <WindowSummary buttons className="pg-summary" data-direction={direction} title={`순매수 ${netText}주 (${amountText}) · 매수 ${formatQuantity(buy)}주 · 매도 ${formatQuantity(sell)}주`}>
        <FigureButton
          label="순매수"
          tone={valueTone}
          data-testid="program-net-toggle"
          aria-pressed={showAmount}
          title={showAmount ? "눌러서 수량 보기" : "눌러서 금액 보기"}
          onClick={() => setUnit((current) => (current === "qty" ? "amount" : "qty"))}
        >
          {showAmount ? (
            <span data-testid="program-net-amount" data-dir={amountDirection}>{amountText}</span>
          ) : (
            <><span data-testid="program-net-qty">{netText}</span>주</>
          )}
        </FigureButton>
        <span className="pg-totals">
          <span>매수 <b data-testid="program-buy-qty">{formatQuantity(buy)}</b> · 매도 <b data-testid="program-sell-qty">{formatQuantity(sell)}</b></span>
        </span>
        {collapsed && fallbackBadge}
        {collapsed && trendSpark}
      </WindowSummary>
    </>
  );
});

const TONE_CLASS = { up: "mw-up", down: "mw-down", flat: undefined } as const;

const NO_OLDER: ProgramOlderBottom = { kind: "end" };

const Table = memo(function Table({
  lines,
  previousClose,
  bottom = NO_OLDER,
  onMore,
  droppedLines = 0,
}: {
  lines: readonly ProgramLine[];
  previousClose: number | null;
  bottom?: ProgramOlderBottom;
  onMore?: (cursor: string) => void;
  droppedLines?: number;
}) {
  const visible = useMemo(() => nonZeroChangeLines(lines).reverse(), [lines]);
  const rows = useMemo(() => rowsOf(visible), [visible]);
  const bold = useMemo(() => boldKeys(rows), [rows]);
  const widths = useWidestColumns(rows);
  const windowed = useWindowedRows(visible.length);
  const style = { "--pg-time": `${widths[0]}ch`, "--pg-change": `${widths[2]}ch` } as CSSProperties;
  const truncatedText = droppedLines > 0 ? `이전 ${droppedLines}줄은 보이지 않습니다` : "이전 줄 중 일부는 보이지 않습니다";
  const showsCut = droppedLines > 0 || bottom.kind === "cut" || (bottom.kind === "more" && onMore === undefined);
  const moreCursor = bottom.kind === "more" ? bottom.cursor : null;
  useEffect(() => {
    if (moreCursor === null || onMore === undefined) return;
    if (windowed.range.end >= visible.length - LOAD_AHEAD_ROWS) onMore(moreCursor);
  }, [moreCursor, onMore, windowed.range.end, visible.length]);
  return (
    <div className="pg-table" role="table" aria-label="프로그램 체결" style={style}>
      <ColHead className="pg-tr pg-th" role="row"><span role="columnheader">시각</span><span role="columnheader" className="pg-price pg-num">현재가</span><span role="columnheader" className="pg-num">순매수 증감</span></ColHead>
      <div ref={windowed.scroller} className="pg-body" onScroll={windowed.onScroll}>
        <div ref={windowed.list} className="pg-rows" style={windowed.spacing}>
          {visible.slice(windowed.range.start, windowed.range.end).map((line) =>
            line.kind === "gap" ? (
              <div key={line.key} className="pg-gap" role="row" data-testid="program-gap" title={`${line.time} 끊김 · 연결이 끊겼다 이어진 사이는 비어 있습니다`}>
                <span className="pg-gap-label">{line.time} 끊김<span className="pg-gap-detail"> · 이 사이 비어 있음</span></span>
              </div>
            ) : (
              <div key={line.row.key} className="pg-tr" role="row" data-testid="program-row" data-source={line.row.source} data-hl={bold.has(line.row.key) ? "" : undefined} data-side={line.row.netQtyChange > 0 ? "buy" : "sell"} title={`${line.row.time} · 현재가 ${priceText(line.row)}`}>
                <span role="cell" className="pg-time">{line.row.time}</span>
                <span role="cell" className={`pg-price pg-num ${line.row.price === null ? "" : TONE_CLASS[priceTone(line.row.price, previousClose)] ?? ""}`}>{priceText(line.row)}</span>
                <span role="cell" className="pg-change pg-num" data-testid="program-change">
                  <em className={line.row.netQtyChange > 0 ? "mw-up" : line.row.netQtyChange < 0 ? "mw-down" : undefined}>{changeText(line.row)}</em>
                </span>
              </div>
            ),
          )}
        </div>
        {showsCut ? (
          <div className="pg-truncated" data-testid="program-truncated" title={truncatedText}>
            <span className="pg-truncated-label">{truncatedText}</span>
          </div>
        ) : bottom.kind === "loading" ? (
          <div className="pg-older" data-testid="program-older" data-state="loading">
            <span className="pg-truncated-label">이전 줄 불러오는 중</span>
          </div>
        ) : bottom.kind === "failed" ? (
          <div className="pg-older" data-testid="program-older" data-state="failed">
            <span className="pg-truncated-label">이전 줄을 불러오지 못했습니다</span>
            <TextButton onClick={() => onMore?.(bottom.cursor)}>다시 시도</TextButton>
          </div>
        ) : null}
      </div>
    </div>
  );
});

function ProgramBody({ id, code }: { id: WindowId; code: SymbolCode }) {
  const collapsed = useSymbolRowCollapsed(id);
  const windowVisible = useWindowVisible();
  const replayEnabled = useBookReplayEnabled(code, id);
  const cursor = useWorkspaceReplayCursor(code, id);
  const isLive = cursor.kind === "live";
  const liveActive = windowVisible && isLive;
  const replay = useProgramReplay(code, cursor, id);
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    if (!liveActive) return;
    const timer = setInterval(() => setClockTick((tick) => tick + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [liveActive]);
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const today = useMemo(() => kstDateOf(serverNow(serverTimeOrigin)), [serverTimeOrigin, clockTick, liveActive]);
  const sourceRevision = useMarketSourceRevision();

  const history = useQuery({
    queryKey: ["program-trades", code, today, sourceRevision],
    queryFn: ({ signal }) => getJson<ProgramTradeTimeline>(`/api/symbols/${encodeURIComponent(code)}/program-trades`, signal),
    enabled: liveActive,
    staleTime: (query) => {
      const data = query.state.data;
      if (!data || data.points.length === 0) return 0;
      if (data.date != null && data.date !== today) return 0;
      return PROGRAM_HISTORY_STALE_MS;
    },
    gcTime: PROGRAM_HISTORY_GC_MS,
    refetchOnWindowFocus: false,
  });

  const { live, rejected, showFreshLive } = useLiveProgram(code, today, sourceRevision, liveActive);
  const prevLiveActive = useRef(liveActive);
  const resumeRun = useRef(0);
  useEffect(() => {
    if (!prevLiveActive.current && liveActive) {
      const run = ++resumeRun.current;
      void history.refetch().finally(() => {
        if (resumeRun.current === run) showFreshLive();
      });
    }
    if (!liveActive) resumeRun.current += 1;
    prevLiveActive.current = liveActive;
  }, [liveActive, history.refetch, showFreshLive]);
  const feedClosed = useSymbolRegularClosed(code);
  const rejection = useShownRejection(rejected, feedClosed);
  const hasLive = live.latest !== null;
  const historyDate = history.data?.date ?? null;
  const isFallbackHistory = historyDate !== null && historyDate !== today;
  const fallbackDate = isFallbackHistory && !hasLive ? historyDate : null;

  const refetchedLiveDay = useRef<string | null>(null);
  useEffect(() => {
    if (!liveActive || !hasLive || !isFallbackHistory) return;
    if (refetchedLiveDay.current === today) return;
    refetchedLiveDay.current = today;
    void history.refetch();
  }, [liveActive, hasLive, isFallbackHistory, today, history.refetch]);

  const older = useOlderProgram(code, history.data, `${code}:${history.dataUpdatedAt}`);
  const olderRemains = older.bottom.kind !== "end";
  const historyPoints = useMemo(() => withOlderPoints(history.data?.points ?? [], older.points), [history.data, older.points]);
  const past = useMemo(() => historyRows(historyPoints, olderRemains), [historyPoints, olderRemains]);
  const loadsOlder = liveActive && !(isFallbackHistory && live.firstLiveTime !== null);
  const historyAheadOfLive = useMemo(() => isHistoryFresherThanLive(past, live, isFallbackHistory), [past, live, isFallbackHistory]);
  const keptHistory = useMemo(
    () => (historyAheadOfLive ? past : keepProgramHistory(past, live.firstLiveTime, isFallbackHistory)),
    [historyAheadOfLive, past, live.firstLiveTime, isFallbackHistory],
  );
  const keptHistoryLines = useMemo(
    () => nonZeroChangeLines(keptHistory.map((row): ProgramLine => ({ kind: "row", row }))),
    [keptHistory],
  );
  const keptHistoryTrend = useMemo(
    () => keptHistory.map((row) => row.netQty),
    [keptHistory],
  );
  const lines = useMemo(
    () => (historyAheadOfLive || live.lines.length === 0 ? keptHistoryLines : [...keptHistoryLines, ...live.lines]),
    [historyAheadOfLive, keptHistoryLines, live.lines],
  );
  const trend = useMemo(
    () => (historyAheadOfLive || live.trend.length === 0 ? keptHistoryTrend : [...keptHistoryTrend, ...live.trend]),
    [historyAheadOfLive, keptHistoryTrend, live.trend],
  );
  const latest = historyAheadOfLive ? keptHistory.at(-1) : (live.latest ?? keptHistory.at(-1));
  const { previousClose: livePreviousClose } = useDayQuote(code, "combined");
  const effectivePreviousClose =
    replay.kind === "past"
      ? resolveReplayPreviousClose(replay.previousClose, cursor.kind === "pointed" && cursor.isToday, livePreviousClose)
      : livePreviousClose;

  const statusBar = (
    <MarketFeedStatusBar
      testId="program-status-slot"
      rejection={rejection}
      subject="프로그램"
      replay={replay}
      replayEnabled={replayEnabled}
    />
  );

  if (replay.kind === "none") {
    return (
      <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="none">
        {!collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
        {replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />}
        {statusBar}
      </div>
    );
  }

  if (replay.kind === "past") {
    if (replay.rowCount === 0) {
      return (
        <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="past">
          {!collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
          <EmptyState
            title={
              replay.venueScope === "krx_archive"
                ? "KRX 아카이브에는 프로그램 매매 데이터가 없습니다"
                : "이 시각까지 프로그램 매매 자료가 없습니다"
            }
          />
          {statusBar}
        </div>
      );
    }
    return (
      <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="past">
        <Summary windowId={id} code={code} latest={replay.latest} trend={replay.trend} fallbackDate={null} collapsed={collapsed} />
        <Table lines={replay.lines} previousClose={effectivePreviousClose} />
        {statusBar}
      </div>
    );
  }

  const showData = !(history.isPending && !hasLive) && !(history.isError && !hasLive) && !(history.isSuccess && past.length === 0 && !hasLive);
  const content = history.isPending && !hasLive ? <Skeleton label="프로그램 매매 불러오는 중" />
    : history.isError && !hasLive ? <ErrorState message="프로그램 매매를 불러오지 못했습니다" retry={() => void history.refetch()} />
    : history.isSuccess && past.length === 0 && !hasLive ? <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
    : <Table lines={lines} previousClose={effectivePreviousClose} bottom={older.bottom} onMore={loadsOlder ? older.load : undefined} droppedLines={live.droppedLines} />;
  return (
    <div className="mw-frame pg" data-testid="program-window" data-symbol={code}>
      {showData ? <Summary windowId={id} code={code} latest={latest} trend={trend} fallbackDate={fallbackDate} collapsed={collapsed} /> : !collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
      {content}
      {statusBar}
    </div>
  );
}

export function ProgramWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <ProgramBody key={code} id={id} code={code} />}</MarketWindowGate>;
}
