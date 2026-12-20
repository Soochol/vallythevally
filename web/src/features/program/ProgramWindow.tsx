import { type CSSProperties, memo, useEffect, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { useLayoutStore } from "../../stores/layout";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { resolveReplayPreviousClose } from "../book-replay/replay";
import { useProgramReplay } from "../book-replay/useProgramReplay";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { formatMonthDay } from "../brokers/history";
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
import { boldKeys, type ColumnWidths, eokFromMillionWon, formatEokAmount, nonZeroChangeLines, type ProgramLine, type ProgramOlderBottom, type ProgramRow, rowsOf, trendSparkPoints, widestSoFar } from "./program";
import { useProgramTape } from "./useProgramTape";

const quantityFormat = new Intl.NumberFormat("ko-KR");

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
  const unit = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === windowId);
    return win?.kind === "program" ? (win.unit ?? "qty") : "qty";
  });
  const setProgramNetUnit = useLayoutStore((s) => s.setProgramNetUnit);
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
          aria-label={`순매수 ${showAmount ? amountText : `${netText}주`}`}
          aria-pressed={showAmount}
          title={showAmount ? "눌러서 수량 보기" : "눌러서 금액 보기"}
          onClick={() => setProgramNetUnit(windowId, showAmount ? "qty" : "amount")}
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
  const tape = useProgramTape(code, { active: liveActive, older: true });
  const feedClosed = useSymbolRegularClosed(code);
  const rejection = useShownRejection(tape.rejected, feedClosed);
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

  const showData = tape.status === "ready";
  const content = tape.status === "loading" ? <Skeleton label="프로그램 매매 불러오는 중" />
    : tape.status === "failed" ? <ErrorState message="프로그램 매매를 불러오지 못했습니다" retry={tape.retry} />
    : tape.status === "empty" ? <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
    : <Table lines={tape.lines} previousClose={effectivePreviousClose} bottom={tape.olderBottom} onMore={tape.loadOlder} droppedLines={tape.droppedLines} />;
  return (
    <div className="mw-frame pg" data-testid="program-window" data-symbol={code}>
      {showData ? <Summary windowId={id} code={code} latest={tape.latest} trend={tape.trend} fallbackDate={tape.fallbackDate} collapsed={collapsed} /> : !collapsed && <WindowToolbar><MarketSymbolName windowId={id} code={code} /></WindowToolbar>}
      {content}
      {statusBar}
    </div>
  );
}

export function ProgramWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <ProgramBody key={code} id={id} code={code} />}</MarketWindowGate>;
}
