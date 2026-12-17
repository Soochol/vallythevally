import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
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
import { resolveFeedStatus } from "../market-window/feedStatus";
import { MarketFeedStatusBar } from "../market-window/MarketStatusBar";
import { useFeedDownSince } from "../market-window/feedStatus";
import { type FeedGapCause, recordFeedGap } from "../../feed/lossGate";
import { priceTone } from "../market-window/PriceLadder";
import { formatQuantity, withSign } from "../market-window/format";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { ErrorState, EmptyState, Skeleton } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import { ColHead } from "../ui/ColHead";
import { Figure, WindowSummary, WindowToolbar } from "../ui/WindowRows";
import { boldKeys, type ColumnWidths, EMPTY_PROGRAM_LIVE, eokFromMillionWon, formatEokAmount, historyRows, isHistoryFresherThanLive, keepProgramHistory, nonZeroChangeLines, type ProgramLine, type ProgramLiveState, type ProgramRow, reduceProgramLive, rowsOf, sparklinePoints, widestSoFar } from "./program";

const SPARK_WIDTH = 100;
const SPARK_HEIGHT = 16;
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
  const [linkLive, setLinkLive] = useState(true);
  const [downReason, setDownReason] = useState<FeedCloseReason | null>(null);
  const [socketOpen, setSocketOpen] = useState(true);
  const resetKey = useRef(`${code}:${today}:${sourceRevision}`);
  const wasActive = useRef(active);
  useEffect(() => {
    const key = `${code}:${today}:${sourceRevision}`;
    if (resetKey.current !== key) {
      resetKey.current = key;
      foldHeld(() => EMPTY_PROGRAM_HELD);
      setRejected(null);
      setLinkLive(true);
      setDownReason(null);
    }
    if (!active) {
      wasActive.current = false;
      return;
    }
    if (!wasActive.current) {
      wasActive.current = true;
      foldHeld((state) => ({ live: EMPTY_PROGRAM_LIVE, shownUntilHistory: state.shownUntilHistory ?? state.live }));
      setRejected(null);
      setLinkLive(true);
      setDownReason(null);
    }
    let sawRow = false;
    const gaps = {
      open: (at: number, cause: FeedGapCause) => {
        if (sawRow) fold((state) => reduceProgramLive(state, { type: "gap", at, cause }));
      },
    };
    const stopWatch = marketSocket.watch((connection) => setSocketOpen(connection.socket === "open"));
    const stopFeed = marketSocket.subscribeFeed({ symbol: code, kind: "program" }, (m) => {
      if (m.type === "feed_program") {
        setLinkLive(true);
        setDownReason(null);
        if (kstDateOf(m.row.t * 1000) !== today) return;
        sawRow = true;
        fold((state) => reduceProgramLive(state, { type: "row", row: m.row }));
      } else if (m.type === "feed_subscribed") {
        setLinkLive(true);
        setDownReason(null);
        setRejected(null);
      } else if (m.type === "sub_error") {
        setRejected(m.code);
      } else if (m.type === "feed_link") {
        setLinkLive(m.link !== "lost");
        setDownReason(m.link === "lost" ? (m.reason ?? null) : null);
        recordFeedGap(m, gaps);
      } else if (m.type === "resync") {
        setRejected(null);
        setDownReason(null);
        recordFeedGap(m, gaps);
      }
    });
    return () => {
      stopWatch();
      stopFeed();
    };
  }, [code, today, sourceRevision, active, fold, foldHeld]);
  const connected = socketOpen && linkLive;
  const downSince = useFeedDownSince(connected);
  return { live: held.shownUntilHistory ?? held.live, connected, rejected, downSince, downReason: linkLive ? null : downReason, showFreshLive };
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

const Summary = memo(function Summary({ windowId, code, latest, trend, fallbackDate }: { windowId: WindowId; code: SymbolCode; latest: ProgramRow | undefined; trend: readonly number[]; fallbackDate: string | null }) {
  const net = latest?.netQty ?? 0;
  const amount = eokFromMillionWon(latest?.netAmountMillionWon ?? 0);
  const direction = net > 0 ? "up" : net < 0 ? "down" : "flat";
  const amountDirection = amount > 0 ? "up" : amount < 0 ? "down" : undefined;
  const points = useMemo(() => sparklinePoints(trend, SPARK_WIDTH, SPARK_HEIGHT), [trend]);
  const buy = latest?.buyQty ?? 0;
  const sell = latest?.sellQty ?? 0;
  const netText = withSign(net, formatQuantity(Math.abs(net)));
  const amountText = withSign(amount, formatEokAmount(Math.abs(amount)));
  const fallbackLabel = fallbackDate === null ? null : formatMonthDay(fallbackDate);
  return (
    <>
      <WindowToolbar
        className="pg-toolbar"
        trailing={
          <>
            {fallbackLabel !== null && (
              <span className="pg-date" data-testid="program-fallback-date" title={`${fallbackLabel} 마감`}>
                {fallbackLabel}<span className="pg-date-suffix"> 마감</span>
              </span>
            )}
            <svg className="pg-spark" data-direction={direction} viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} preserveAspectRatio="none" role="img" aria-label="순매수 누적 추이" data-testid="program-trend">
              {points && <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />}
            </svg>
          </>
        }
      >
        <MarketSymbolName windowId={windowId} code={code} />
      </WindowToolbar>
      <WindowSummary className="pg-summary" data-direction={direction} title={`순매수 ${netText}주 (${amountText}) · 매수 ${formatQuantity(buy)}주 · 매도 ${formatQuantity(sell)}주`}>
        <Figure label="순매수" tone={direction === "flat" ? undefined : direction}>
          <span data-testid="program-net-qty">{netText}</span>주
        </Figure>
        <Figure label="금액" data-figure="amount" tone={amountDirection}>
          <span data-testid="program-net-amount" data-dir={amountDirection}>{amountText}</span>
        </Figure>
        <span className="pg-totals">
          <span>매수 <b data-testid="program-buy-qty">{formatQuantity(buy)}</b> · 매도 <b data-testid="program-sell-qty">{formatQuantity(sell)}</b></span>
        </span>
      </WindowSummary>
    </>
  );
});

const TONE_CLASS = { up: "mw-up", down: "mw-down", flat: undefined } as const;

const Table = memo(function Table({
  lines,
  previousClose,
  truncated = false,
  droppedLines = 0,
}: {
  lines: readonly ProgramLine[];
  previousClose: number | null;
  truncated?: boolean;
  droppedLines?: number;
}) {
  const visible = useMemo(() => nonZeroChangeLines(lines).reverse(), [lines]);
  const rows = useMemo(() => rowsOf(visible), [visible]);
  const bold = useMemo(() => boldKeys(rows), [rows]);
  const widths = useWidestColumns(rows);
  const windowed = useWindowedRows(visible.length);
  const style = { "--pg-time": `${widths[0]}ch`, "--pg-change": `${widths[2]}ch` } as CSSProperties;
  const truncatedText = droppedLines > 0 ? `이전 ${droppedLines}줄은 보이지 않습니다` : "이전 줄 중 일부는 보이지 않습니다";
  return (
    <div className="pg-table" role="table" aria-label="프로그램 체결" style={style}>
      <ColHead className="pg-tr pg-th" role="row"><span role="columnheader">시각</span><span role="columnheader" className="pg-price pg-num">현재가</span><span role="columnheader" className="pg-num">순매수 증감</span></ColHead>
      <div ref={windowed.scroller} className="pg-body" onScroll={windowed.onScroll}>
        <div ref={windowed.list} className="pg-rows" style={windowed.spacing}>
          {visible.slice(windowed.range.start, windowed.range.end).map((line) =>
            line.kind === "gap" ? (
              <div key={line.key} className="pg-gap" role="row" data-testid="program-gap" data-cause={line.cause} title={`${line.time} 끊김 · 연결이 끊겼다 이어진 사이는 비어 있습니다`}>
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
        {(droppedLines > 0 || truncated) && (
          <div className="pg-truncated" data-testid="program-truncated" title={truncatedText}>
            <span className="pg-truncated-label">{truncatedText}</span>
          </div>
        )}
      </div>
    </div>
  );
});

function ProgramBody({ id, code }: { id: WindowId; code: SymbolCode }) {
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

  const { live, connected, rejected, downSince, downReason, showFreshLive } = useLiveProgram(code, today, sourceRevision, liveActive);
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
  const feedStatus = resolveFeedStatus({ connected, rejected, downSince, downReason }, feedClosed);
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

  const past = useMemo(() => historyRows(history.data?.points ?? [], history.data?.truncated === true), [history.data]);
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
      feed={feedStatus}
      subject="프로그램"
      replay={replay}
      replayEnabled={replayEnabled}
      feedClosed={feedClosed}
    />
  );

  if (replay.kind === "none") {
    return (
      <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="none">
        <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>
        {replay.edge !== undefined ? <HistoryEdgeEmpty edge={replay.edge} /> : <EmptyState title={replay.reason} />}
        {statusBar}
      </div>
    );
  }

  if (replay.kind === "past") {
    if (replay.rowCount === 0) {
      return (
        <div className="mw-frame pg" data-testid="program-window" data-symbol={code} data-replay="past">
          <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>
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
        <Summary windowId={id} code={code} latest={replay.latest} trend={replay.trend} fallbackDate={null} />
        <Table lines={replay.lines} previousClose={effectivePreviousClose} />
        {statusBar}
      </div>
    );
  }

  const showData = !(history.isPending && !hasLive) && !(history.isError && !hasLive) && !(history.isSuccess && past.length === 0 && !hasLive);
  const content = history.isPending && !hasLive ? <Skeleton label="프로그램 매매 불러오는 중" />
    : history.isError && !hasLive ? <ErrorState message="프로그램 매매를 불러오지 못했습니다" retry={() => void history.refetch()} />
    : history.isSuccess && past.length === 0 && !hasLive ? <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
    : <Table lines={lines} previousClose={effectivePreviousClose} truncated={history.data?.truncated === true} droppedLines={live.droppedLines} />;
  return (
    <div className="mw-frame pg" data-testid="program-window" data-symbol={code}>
      {showData ? <Summary windowId={id} code={code} latest={latest} trend={trend} fallbackDate={fallbackDate} /> : <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
      {content}
      {statusBar}
    </div>
  );
}

export function ProgramWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <ProgramBody key={code} id={id} code={code} />}</MarketWindowGate>;
}
