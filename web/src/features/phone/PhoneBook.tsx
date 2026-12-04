import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { type CallAuctionViewState, useCallAuctionSession } from "../../stores/callAuctionSession";
import type { ChartWindowState } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { useSymbolVi } from "../../stores/symbolVi";
import { useVenue } from "../../stores/ui";
import { useViSession, type ViViewState } from "../../stores/viSession";
import { type BookView, stripTotals } from "../book/bookModel";
import { visibleExpected } from "../book/sessionWindows";
import { useBookFeed } from "../book/useBookFeed";
import { replayReference, resolveReplayPreviousClose } from "../book-replay/replay";
import { useBookReplay, useBookReplayEnabled } from "../book-replay/useBookReplay";
import { useTradesReplay } from "../book-replay/useTradesReplay";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { DialogFrame } from "../dialog/DialogParts";
import { CloseIcon } from "../icons";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { viForExpected } from "../market-window/ladderMarket";
import { MarketStatusSlot, ReplayStatusLine } from "../market-window/MarketStatusBar";
import { tradeRows } from "../market-window/recentTrades";
import { useShownVenue } from "../market-window/useShownVenue";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { formatSecond, type TradeRow } from "../trades/tape";
import { useTradeTape } from "../trades/useTradeTape";
import { VenueFallbackBadge } from "../venue/VenuePicker";

type BookSheetTab = "book" | "trades";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const EXPAND_DRAG_THRESHOLD = 40;
const CLOCK_MS = 1000;

export function PhoneBook({ cell, info }: { cell: ChartWindowState; info: SymbolInfo | undefined }) {
  const open = useSelectionStore((s) => s.dialog?.kind === "phone-book");
  const blocked = isIndexCode(cell.symbol);
  useEffect(() => {
    if (open && blocked) useSelectionStore.getState().closeDialog();
  }, [open, blocked]);
  if (!open || blocked) return null;
  return <PhoneBookSheet key={cell.symbol} cellId={cell.id} code={cell.symbol} info={info} />;
}

function PhoneBookSheet({ cellId, code, info }: { cellId: WindowId; code: SymbolCode; info: SymbolInfo | undefined }) {
  const titleId = useId();
  const closeDialog = useSelectionStore((s) => s.closeDialog);
  const beforeConnect = useBeforeConnect();
  const appVenue = useVenue();
  const venue = useShownVenue(code);
  const [tab, setTab] = useState<BookSheetTab>("book");
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const replayEnabled = useBookReplayEnabled(code, cellId);
  const replay = useBookReplay(code, cellId);
  const cursor = useWorkspaceReplayCursor(code, cellId);
  const tradesReplay = useTradesReplay(code, cursor, venue, 0, cellId);
  const activeReplay = tab === "book" ? replay : tradesReplay;
  const gated = beforeConnect !== null && activeReplay.kind === "live";
  const liveBookEnabled = beforeConnect === null && replay.kind === "live";
  const liveTradesEnabled = beforeConnect === null && tradesReplay.kind === "live" && tab === "trades";

  const feed = useBookFeed(code, venue, null, liveBookEnabled);
  const tape = useTradeTape(marketSocket, code, venue, 1, liveTradesEnabled);
  const liveTrades = useMemo(() => tradeRows(tape.state, tape.state.historyVenue ?? venue), [tape.state, venue]);
  const replayTrades = useMemo(
    () => (tradesReplay.kind === "past" ? tradesReplay.entries.filter((entry): entry is TradeRow => entry.kind === "trade") : []),
    [tradesReplay],
  );
  const trades = tradesReplay.kind === "live" ? liveTrades : replayTrades;

  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const [nowSeconds, setNowSeconds] = useState<UnixSeconds>(() => Math.floor(serverNow(serverTimeOrigin) / 1000));
  useEffect(() => {
    if (!liveBookEnabled && replay.kind !== "past") return;
    setNowSeconds(Math.floor(serverNow(serverTimeOrigin) / 1000));
    if (!liveBookEnabled) return;
    const timer = setInterval(() => setNowSeconds(Math.floor(serverNow(serverTimeOrigin) / 1000)), CLOCK_MS);
    return () => clearInterval(timer);
  }, [liveBookEnabled, replay.kind, serverTimeOrigin]);

  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const nxtEnabled = info?.nxtEnabled === true;
  const expectedVi = viForExpected(venue, krxVi, nxtVi);
  const liveView = feed.book.phase === "empty" ? null : feed.book.view;
  const replayRef =
    replay.kind === "past"
      ? replayReference(replay.at, nowSeconds, { previousClose: feed.previousClose, bounds: { lower: null, upper: null } }, replay.previousClose)
      : null;
  const view = replay.kind === "live" ? liveView : replay.kind === "past" ? replay.book : null;
  const lastPrice = replay.kind === "live" ? feed.lastPrice : replay.kind === "past" ? replay.lastPrice : null;
  const previousClose = replay.kind === "live" ? feed.previousClose : replayRef?.previousClose ?? null;
  const afterHours = replay.kind === "live" ? feed.afterHours?.totals ?? null : null;
  const expected = replay.kind === "live" && liveView !== null ? visibleExpected(liveView.t, nowSeconds, liveView.expected, expectedVi, venue, nxtEnabled) : null;
  const viState = useViSession(code, expectedVi, expected, liveBookEnabled, liveView !== null, liveView?.t ?? null);
  const auctionState = useCallAuctionSession(code, venue, nxtEnabled, expected, liveBookEnabled && liveView !== null && viState.kind === "inactive", liveView?.t ?? null);
  const tradesPreviousClose =
    tradesReplay.kind === "past"
      ? resolveReplayPreviousClose(tradesReplay.previousClose, cursor.kind === "pointed" && cursor.isToday, feed.previousClose)
      : feed.previousClose;

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let pointerId: number | null = null;
    let startY = 0;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-sheet-handle]") === null) return;
      pointerId = event.pointerId;
      startY = event.clientY;
    };
    const onMove = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      if (startY - event.clientY >= EXPAND_DRAG_THRESHOLD) {
        setExpanded(true);
        pointerId = null;
      }
    };
    const onEnd = (event: PointerEvent) => {
      if (event.pointerId === pointerId) pointerId = null;
    };
    panel.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      panel.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
  }, []);

  const panelClass = expanded
    ? "dialog-raised phone:h-[calc(100dvh-var(--safe-top)-var(--size-8))] phone:!max-h-[calc(100dvh-var(--safe-top)-var(--size-8))]"
    : "dialog-raised";

  return (
    <DialogFrame solid panelRef={panelRef} panelClassName={panelClass} labelledBy={titleId} width="w-[min(460px,calc(100vw-32px))]" onClose={closeDialog}>
      <div className="ui-dialog-head gap-2 py-2">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-l font-[600]">
          {info?.name ?? code} 호가
        </h2>
        {venue !== appVenue && replay.kind === "live" && <VenueFallbackBadge />}
        {tab === "book" && !gated && (
          <button
            type="button"
            className="btn h-11 min-w-11 flex-none px-3 text-s"
            aria-pressed={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "5단계" : "10단계"}
          </button>
        )}
        <button type="button" className="icon-btn h-11 w-11 flex-none" aria-label="호가 닫기" title="닫기 (Esc)" onClick={closeDialog}>
          <CloseIcon />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col" data-testid="phone-book-body" data-replay={activeReplay.kind === "live" ? undefined : activeReplay.kind}>
        <div className="flex flex-none items-center justify-between border-b border-line px-4">
          <div role="tablist" aria-label="호가 체결" className="ui-seg">
            <button type="button" role="tab" aria-selected={tab === "book"} className="ui-seg-item" onClick={() => setTab("book")}>
              호가
            </button>
            <button type="button" role="tab" aria-selected={tab === "trades"} className="ui-seg-item" onClick={() => setTab("trades")}>
              체결
            </button>
          </div>
        </div>

        {gated ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            <BeforeConnectCard notice={beforeConnect} />
          </div>
        ) : tab === "book" ? (
          <PhoneBookLadder
            view={view}
            afterHours={afterHours}
            lastPrice={lastPrice}
            previousClose={previousClose}
            depth={expanded ? 10 : 5}
            failed={feed.snapshotFailed}
            replayReason={replay.kind === "none" ? replay.reason : null}
            onRetry={feed.retry}
            viState={viState}
            auctionState={auctionState}
          />
        ) : (
          <PhoneBookTrades
            rows={trades}
            previousClose={tradesPreviousClose}
            status={tradesReplay.kind === "live" ? tape.history : "ready"}
            replayReason={tradesReplay.kind === "none" ? tradesReplay.reason : null}
            isPast={tradesReplay.kind === "past"}
            onRetry={tape.retry}
          />
        )}

        {!gated && replayEnabled && (
          <MarketStatusSlot testId="phone-book-status-slot">
            <ReplayStatusLine view={activeReplay} subject={tab === "book" ? "호가" : "체결"} showVenueBadge />
          </MarketStatusSlot>
        )}
      </div>
    </DialogFrame>
  );
}

function PhoneBookLadder({
  view,
  afterHours,
  lastPrice,
  previousClose,
  depth,
  failed,
  replayReason,
  onRetry,
  viState,
  auctionState,
}: {
  view: BookView | null;
  afterHours: { readonly askQty: number; readonly bidQty: number } | null;
  lastPrice: number | null;
  previousClose: number | null;
  depth: 5 | 10;
  failed: boolean;
  replayReason: string | null;
  onRetry: () => void;
  viState: ViViewState;
  auctionState: CallAuctionViewState;
}) {
  if (replayReason !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <EmptyState title={replayReason} />
      </div>
    );
  }
  if (view === null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {failed ? <ErrorState message="호가를 불러오지 못했습니다" retry={onRetry} /> : <Skeleton label="호가 불러오는 중" shape="row" />}
      </div>
    );
  }

  const asks = [...view.asks.slice(0, depth)].reverse();
  const bids = view.bids.slice(0, depth);
  const maxQty = Math.max(1, ...asks.map((l) => l.quantity), ...bids.map((l) => l.quantity));
  const totals = stripTotals({ ask: view.totalAsk, bid: view.totalBid }, afterHours ? { t: 0, ...afterHours } : null);
  const expectedActive = viState.kind === "active" || auctionState.kind === "active";

  return (
    <>
      <div className="ph-head-slot">
        {expectedActive ? (
          <ExpectedHeaderBar viState={viState} auctionState={auctionState} previousClose={previousClose} variant="book" />
        ) : (
          <div
            className="box-border grid h-[var(--mw-colhead-h)] grid-cols-[minmax(0,1fr)_minmax(112px,auto)_minmax(0,1fr)] items-center border-b border-line px-3 text-xs text-text-3"
            role="row"
            data-testid="phone-book-colhead"
          >
            <span role="columnheader" className="text-right">매도잔량</span>
            <span role="columnheader" className="text-center">호가</span>
            <span role="columnheader" className="text-left">매수잔량</span>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto tabular-nums" data-testid="phone-book-ladder">
        {asks.map((level) => (
          <BookLevelRow key={`ask-${level.price}`} side="ask" level={level} maxQty={maxQty} lastPrice={lastPrice} previousClose={previousClose} />
        ))}
        {bids.map((level) => (
          <BookLevelRow key={`bid-${level.price}`} side="bid" level={level} maxQty={maxQty} lastPrice={lastPrice} previousClose={previousClose} />
        ))}
      </div>
      <div className="grid flex-none grid-cols-2 items-center border-t border-line px-4 py-2 text-s tabular-nums" data-testid="phone-book-totals">
        <div className="flex items-baseline gap-2">
          <span className="text-xs text-text-3">매도 총잔량</span>
          <strong className="font-[600] text-down">{totals.ask === null ? "—" : formatQuantity(totals.ask)}</strong>
        </div>
        <div className="flex items-baseline justify-end gap-2">
          <span className="text-xs text-text-3">매수 총잔량</span>
          <strong className="font-[600] text-up">{totals.bid === null ? "—" : formatQuantity(totals.bid)}</strong>
        </div>
      </div>
    </>
  );
}

function BookLevelRow({
  side,
  level,
  maxQty,
  lastPrice,
  previousClose,
}: {
  side: "ask" | "bid";
  level: BookLevel;
  maxQty: number;
  lastPrice: number | null;
  previousClose: number | null;
}) {
  const rate = previousClose !== null && previousClose > 0 ? ((level.price - previousClose) / previousClose) * 100 : null;
  const priceDir = rate === null ? "flat" : direction(rate);
  const ratio = Math.min(100, Math.round((level.quantity / maxQty) * 100));
  const isLast = lastPrice !== null && level.price === lastPrice;

  return (
    <div
      data-book-row={side}
      className={`grid min-h-11 grid-cols-[minmax(0,1fr)_minmax(112px,auto)_minmax(0,1fr)] items-center border-b border-line-subtle px-3 text-s tabular-nums ${isLast ? "bg-accent-soft" : ""}`}
    >
      <div className="relative flex h-full items-center justify-end overflow-hidden pr-2">
        {side === "ask" && (
          <>
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-1 right-0 rounded-s bg-down-soft" style={{ width: `${ratio}%` }} />
            <span className="relative font-[500] text-text">{formatQuantity(level.quantity)}</span>
          </>
        )}
      </div>
      <div className="flex flex-col items-center justify-center px-2">
        <strong className={`text-m font-[600] leading-tight ${DIR_CLASS[priceDir]}`}>{formatPrice(level.price, false)}</strong>
        {rate !== null && <span className={`text-xs leading-tight ${DIR_CLASS[priceDir]}`}>{formatPercent(rate)}</span>}
      </div>
      <div className="relative flex h-full items-center justify-start overflow-hidden pl-2">
        {side === "bid" && (
          <>
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-1 left-0 rounded-s bg-up-soft" style={{ width: `${ratio}%` }} />
            <span className="relative font-[500] text-text">{formatQuantity(level.quantity)}</span>
          </>
        )}
      </div>
    </div>
  );
}

function PhoneBookTrades({
  rows,
  previousClose,
  status,
  replayReason,
  isPast,
  onRetry,
}: {
  rows: readonly TradeRow[];
  previousClose: number | null;
  status: "loading" | "ready" | "failed";
  replayReason: string | null;
  isPast: boolean;
  onRetry: () => void;
}) {
  if (replayReason !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <EmptyState title={replayReason} />
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {status === "failed" ? (
          <ErrorState message="체결을 불러오지 못했습니다" retry={onRetry} />
        ) : status === "loading" ? (
          <Skeleton label="체결 불러오는 중" shape="row" />
        ) : (
          <EmptyState title={isPast ? "이 시각까지 기록된 체결이 없습니다" : "체결 내역이 없습니다"} />
        )}
      </div>
    );
  }
  return (
    <>
      <div className="grid flex-none grid-cols-[72px_minmax(0,1fr)_minmax(0,1fr)] border-b border-line px-4 py-1.5 text-xs text-text-3">
        <span>시각</span>
        <span className="text-right">체결가</span>
        <span className="text-right">체결량</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto tabular-nums" data-testid="phone-book-trades">
        {rows.slice(0, 60).map((row) => {
          const priceDir = previousClose !== null && previousClose > 0 ? direction(row.price - previousClose) : row.side === "buy" ? "up" : row.side === "sell" ? "down" : "flat";
          const qtyClass = row.side === "buy" ? "text-up" : row.side === "sell" ? "text-down" : "text-text";
          return (
            <div key={row.key} data-trade-row="" className="grid min-h-11 grid-cols-[72px_minmax(0,1fr)_minmax(0,1fr)] items-center border-b border-line-subtle px-4 text-s tabular-nums">
              <span className="text-text-3">{formatSecond(row.secondOfDay)}</span>
              <strong className={`text-right text-m font-[600] ${DIR_CLASS[priceDir]}`}>{formatPrice(row.price, false)}</strong>
              <span className={`text-right font-[500] ${qtyClass}`}>{formatQuantity(row.quantity)}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}
