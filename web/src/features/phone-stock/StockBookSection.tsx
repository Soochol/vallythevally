import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals } from "../../api/queries";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { daySummaryQueryKey, fetchDaySummary } from "../../api/userData";
import type { TradeRow } from "../../feed/tradeTape";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { tradingHoursForTime } from "../../lib/marketSession";
import { isIndexCode } from "../../lib/symbol";
import { type CallAuctionViewState, useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { activeCallAuction, isKrxCloseFilledOnDay, kstDayOf } from "../../stores/expectedHistory";
import { marketSocket } from "../../stores/realtime";
import { useSymbolVi } from "../../stores/symbolVi";
import { useVenue } from "../../stores/ui";
import type { ViViewState } from "../../stores/viSession";
import { ChevronRightIcon } from "../../ui/icons";
import { type BookView, stripTotals } from "../book/bookModel";
import { visibleAfterHours } from "../book/sessionWindows";
import { useBookFeed } from "../book/useBookFeed";
import { useClosingBook } from "../book/useClosingDepth";
import { useBookReplay, useBookReplayEnabled } from "../book-replay/useBookReplay";
import { useTradesReplay } from "../book-replay/useTradesReplay";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { resolveLadderMarket } from "../market-window/ladderMarket";
import { MarketStatusSlot, ReplayOrClosingLine } from "../market-window/MarketStatusBar";
import { useExpectedSessions } from "../market-window/useLadderView";
import { useShownVenue } from "../market-window/useShownVenue";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { useTradeTape } from "../trades/useTradeTape";
import { VenueFallbackBadge } from "../venue/VenuePicker";
import { StockTradesSection } from "./StockTradesSection";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 10;
const MINI_TRADE_LIMIT = 12;

function formatTradeValueCompact(won: number | null | undefined): string {
  if (won === null || won === undefined || !Number.isFinite(won) || won <= 0) return "—";
  if (won >= 1_000_000_000_000) return `${(won / 1_000_000_000_000).toFixed(1)}조`;
  if (won >= 100_000_000) return `${Math.round(won / 100_000_000).toLocaleString("ko-KR")}억`;
  return `${Math.round(won / 10_000).toLocaleString("ko-KR")}만`;
}

function formatOptionalPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return "—";
  return formatPrice(value, false);
}

export interface StockBookSectionProps {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly active?: boolean;
  readonly liveActive: boolean;
  readonly initialShowAllTrades?: boolean;
  readonly previousClose?: number | null;
  readonly onSelectAlertPrice?: (price: number) => void;
  readonly onPriceLongPress?: (price: number) => void;
}

export function StockBookSection({
  cellId,
  code,
  info,
  active,
  liveActive,
  initialShowAllTrades = false,
  previousClose = null,
  onSelectAlertPrice,
  onPriceLongPress,
}: StockBookSectionProps) {
  const [depth, setDepth] = useState<7 | 10>(7);
  const [showAllTrades, setShowAllTrades] = useState(initialShowAllTrades);

  useEffect(() => {
    setShowAllTrades(initialShowAllTrades);
    setDepth(7);
  }, [code, initialShowAllTrades]);

  const handleSelectPrice = onSelectAlertPrice ?? onPriceLongPress;

  if (showAllTrades) {
    return (
      <StockTradesSection
        cellId={cellId}
        code={code}
        active={active ?? liveActive}
        liveActive={liveActive}
        previousClose={previousClose}
        onBackToBook={() => setShowAllTrades(false)}
      />
    );
  }

  return (
    <StockBookGate
      cellId={cellId}
      code={code}
      info={info}
      liveActive={liveActive}
      depth={depth}
      onToggleDepth={() => setDepth((prev) => (prev === 10 ? 7 : 10))}
      onOpenAllTrades={() => setShowAllTrades(true)}
      onSelectAlertPrice={handleSelectPrice}
    />
  );
}

function StockBookGate({
  cellId,
  code,
  info,
  liveActive,
  depth,
  onToggleDepth,
  onOpenAllTrades,
  onSelectAlertPrice,
}: {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly liveActive: boolean;
  readonly depth: 7 | 10;
  readonly onToggleDepth: () => void;
  readonly onOpenAllTrades: () => void;
  readonly onSelectAlertPrice?: (price: number) => void;
}) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);
  const replay = useBookReplay(code, cellId);
  const gated = beforeConnect !== null && replay.kind === "live";

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 호가를 제공하지 않습니다" />
      </div>
    );
  }

  if (gated) {
    return (
      <div className="phone-stock-book-wrap" data-testid="phone-book-body">
        <div className="phone-stock-section-empty">
          <BeforeConnectCard notice={beforeConnect} />
        </div>
      </div>
    );
  }

  return (
    <StockBookContent
      cellId={cellId}
      code={code}
      info={info}
      liveActive={liveActive}
      depth={depth}
      replay={replay}
      onToggleDepth={onToggleDepth}
      onOpenAllTrades={onOpenAllTrades}
      onSelectAlertPrice={onSelectAlertPrice}
    />
  );
}

function StockBookContent({
  cellId,
  code,
  info,
  liveActive,
  depth,
  replay,
  onToggleDepth,
  onOpenAllTrades,
  onSelectAlertPrice,
}: {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly liveActive: boolean;
  readonly depth: 7 | 10;
  readonly replay: ReturnType<typeof useBookReplay>;
  readonly onToggleDepth: () => void;
  readonly onOpenAllTrades: () => void;
  readonly onSelectAlertPrice?: (price: number) => void;
}) {
  const appVenue = useVenue();
  const venue = useShownVenue(code);
  const replayEnabled = useBookReplayEnabled(code, cellId);
  const liveBookEnabled = liveActive && replay.kind === "live";

  const feed = useBookFeed(code, venue, null, liveBookEnabled, { nxtEnabled: info?.nxtEnabled });
  const daySummary = useQuery({
    queryKey: daySummaryQueryKey(code, venue),
    queryFn: ({ signal }) => fetchDaySummary(code, venue, signal),
    staleTime: 60_000,
    enabled: liveBookEnabled,
  }).data;

  const cursor = useWorkspaceReplayCursor(code, cellId);
  const tradesReplay = useTradesReplay(code, cursor, venue, 0, cellId);
  const tape = useTradeTape(code, venue, { active: liveBookEnabled });

  const miniTrades = useMemo<readonly TradeRow[]>(() => {
    if (tradesReplay.kind === "past") {
      return tradesReplay.entries
        .filter((entry): entry is TradeRow => entry.kind === "trade")
        .slice(0, MINI_TRADE_LIMIT);
    }
    if (tape.view === null) return [];
    return tape.view.entries
      .filter((entry): entry is TradeRow => entry.kind === "trade")
      .slice(0, MINI_TRADE_LIMIT);
  }, [tradesReplay, tape.view]);

  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const viActive = krxVi?.active === true || nxtVi?.active === true;
  const nowSeconds = useMarketSessionSeconds(liveBookEnabled || replay.kind === "past", liveBookEnabled && viActive);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(nowSeconds, tradingHours);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(nowSeconds), liveBookEnabled);
  const nxtEnabled = info?.nxtEnabled === true;
  const watchClosingTrades =
    liveBookEnabled &&
    activeCallAuction(nowSeconds, venue, nxtEnabled, isKrxCloseFilledOnDay(krxClosedAt, nowSeconds, hours), hours)?.kind === "closing";
  useEffect(() => {
    if (!watchClosingTrades) return;
    return marketSocket.subscribeFeed({ symbol: code, kind: "trades", venue }, () => {});
  }, [watchClosingTrades, code, venue]);

  const { book, closingNote } = useClosingBook({
    code,
    venue,
    feed,
    nxtEnabled: info?.nxtEnabled,
    fetchEnabled: liveBookEnabled,
    showNote: replay.kind === "live",
  });
  const fundamentals = useFundamentals(code).data;
  const market = resolveLadderMarket({
    book,
    lastPrice: feed.lastPrice,
    previousClose: feed.previousClose,
    fundamentals,
    symbolKind: info?.kind ?? null,
    replay,
    vi: krxVi,
    nxtVi,
    venue,
    nxtEnabled,
    nowSeconds,
    skipSpreadGap: false,
    krxClosedAt,
    tradingHours: hours,
  });

  const { view, headPrice: lastPrice, headPreviousClose: previousClose } = market;
  const afterHours =
    replay.kind === "live"
      ? visibleAfterHours(feed.afterHours?.totals ?? null, nowSeconds, venue, nxtEnabled, hours)
      : null;
  const { viState, auctionState } = useExpectedSessions({ code, venue, nxtEnabled, market, tracking: liveBookEnabled });

  return (
    <div
      className="phone-stock-book-wrap"
      data-testid="phone-book-body"
      data-replay={replay.kind === "live" ? undefined : replay.kind}
    >
      <StockBookLadder
        view={view}
        afterHours={afterHours}
        lastPrice={lastPrice}
        previousClose={previousClose}
        daySummary={daySummary}
        fundamentals={fundamentals}
        miniTrades={miniTrades}
        depth={depth}
        showVenueFallback={venue !== appVenue && replay.kind === "live"}
        failed={feed.snapshotFailed}
        replayReason={replay.kind === "none" ? replay.reason : null}
        onRetry={feed.retry}
        onToggleDepth={onToggleDepth}
        onOpenAllTrades={onOpenAllTrades}
        onSelectAlertPrice={onSelectAlertPrice}
        viState={viState}
        auctionState={auctionState}
      />

      {(replayEnabled || closingNote !== null) && (
        <MarketStatusSlot testId="phone-book-status-slot">
          <ReplayOrClosingLine
            replay={replayEnabled ? replay : null}
            subject="호가"
            showVenueBadge
            closingNote={closingNote}
          />
        </MarketStatusSlot>
      )}
    </div>
  );
}

function StockBookLadder({
  view,
  afterHours,
  lastPrice,
  previousClose,
  daySummary,
  fundamentals,
  miniTrades,
  depth,
  showVenueFallback,
  failed,
  replayReason,
  onRetry,
  onToggleDepth,
  onOpenAllTrades,
  onSelectAlertPrice,
  viState,
  auctionState,
}: {
  readonly view: BookView | null;
  readonly afterHours: { readonly askQty: number; readonly bidQty: number } | null;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly daySummary: SymbolDaySummary | undefined;
  readonly fundamentals: Fundamentals | undefined;
  readonly miniTrades: readonly TradeRow[];
  readonly depth: 7 | 10;
  readonly showVenueFallback: boolean;
  readonly failed: boolean;
  readonly replayReason: string | null;
  readonly onRetry: () => void;
  readonly onToggleDepth: () => void;
  readonly onOpenAllTrades: () => void;
  readonly onSelectAlertPrice?: (price: number) => void;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
}) {
  if (replayReason !== null) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title={replayReason} />
      </div>
    );
  }
  if (view === null) {
    return (
      <div className="phone-stock-section-empty">
        {failed ? (
          <ErrorState message="호가를 불러오지 못했습니다" retry={onRetry} />
        ) : (
          <Skeleton label="호가 불러오는 중" shape="row" />
        )}
      </div>
    );
  }

  const asks = [...view.asks.slice(0, depth)].reverse();
  const bids = view.bids.slice(0, depth);
  const maxQty = Math.max(1, ...asks.map((l) => l.quantity), ...bids.map((l) => l.quantity));
  const totals = stripTotals({ ask: view.totalAsk, bid: view.totalBid }, afterHours ? { t: 0, ...afterHours } : null);
  const expectedActive = viState.kind === "active" || auctionState.kind === "active";
  const askTotal = totals.ask ?? 0;
  const bidTotal = totals.bid ?? 0;
  const sumTotal = askTotal + bidTotal;
  const askRatioPct = sumTotal > 0 ? Math.round((askTotal / sumTotal) * 100) : 50;

  const sideInfoItems: readonly { readonly label: string; readonly value: string }[] = [
    { label: "시가", value: formatOptionalPrice(daySummary?.open) },
    { label: "고가", value: formatOptionalPrice(daySummary?.high) },
    { label: "저가", value: formatOptionalPrice(daySummary?.low) },
    { label: "상한가", value: formatOptionalPrice(fundamentals?.upperLimit) },
    { label: "하한가", value: formatOptionalPrice(fundamentals?.lowerLimit) },
    { label: "거래대금", value: formatTradeValueCompact(daySummary?.tradeValueWon) },
    { label: "전일 종가", value: formatOptionalPrice(previousClose ?? daySummary?.previousClose) },
    { label: "52주 최고", value: formatOptionalPrice(fundamentals?.high52w) },
    { label: "52주 최저", value: formatOptionalPrice(fundamentals?.low52w) },
  ];

  return (
    <>
      {expectedActive && (
        <div className="ph-head-slot">
          <ExpectedHeaderBar
            viState={viState}
            auctionState={auctionState}
            previousClose={previousClose}
            variant="book"
          />
        </div>
      )}

      <div className="phone-stock-book-scroll">
        <div className="phone-stock-ladder num" data-testid="phone-book-ladder">
          {asks.map((level, index) => (
            <AskLevelCells
              key={`ask-${level.price}`}
              level={level}
              maxQty={maxQty}
              lastPrice={lastPrice}
              previousClose={previousClose}
              onSelectAlertPrice={onSelectAlertPrice}
              sidePanel={
                index === 0 ? (
                  <div
                    className="phone-stock-book-side phone-stock-book-side-info"
                    style={{ gridRow: `span ${asks.length}` }}
                  >
                    {sideInfoItems.map((item) => (
                      <div key={item.label} className="phone-stock-book-side-row">
                        <span className="text-text-3">{item.label}</span>
                        <span>{item.value}</span>
                      </div>
                    ))}
                  </div>
                ) : null
              }
            />
          ))}

          <div className="phone-stock-book-mid" data-testid="phone-book-totals">
            <span className="phone-stock-book-mid-side text-down" data-testid="phone-book-total-ask">
              <span>매도</span>
              <strong>{totals.ask === null ? "—" : formatQuantity(totals.ask)}</strong>
            </span>
            <span className="phone-stock-book-ratio" aria-hidden="true">
              <span className="phone-stock-book-ratio-ask" style={{ width: `${askRatioPct}%` }} />
              <span className="phone-stock-book-ratio-bid" style={{ width: `${100 - askRatioPct}%` }} />
            </span>
            <span className="phone-stock-book-mid-side text-up" data-testid="phone-book-total-bid">
              <span>매수</span>
              <strong>{totals.bid === null ? "—" : formatQuantity(totals.bid)}</strong>
            </span>
            {showVenueFallback && <VenueFallbackBadge />}
          </div>

          {bids.map((level, index) => (
            <BidLevelCells
              key={`bid-${level.price}`}
              level={level}
              maxQty={maxQty}
              lastPrice={lastPrice}
              previousClose={previousClose}
              onSelectAlertPrice={onSelectAlertPrice}
              sidePanel={
                index === 0 ? (
                  <div
                    className="phone-stock-book-side phone-stock-book-side-trades"
                    style={{ gridRow: `span ${bids.length}` }}
                  >
                    <button
                      type="button"
                      data-testid="phone-book-all-trades"
                      className="phone-stock-book-all-trades"
                      onClick={onOpenAllTrades}
                    >
                      <span>체결 모두</span>
                      <ChevronRightIcon size={14} />
                    </button>
                    <div className="phone-stock-book-mini-trades" data-testid="phone-book-mini-trades">
                      {miniTrades.map((trade) => {
                        const sideClass =
                          trade.side === "buy" ? "text-up" : trade.side === "sell" ? "text-down" : "text-text-2";
                        return (
                          <div key={trade.key} className={`phone-stock-book-mini-row ${sideClass}`}>
                            <span>{formatPrice(trade.price, false)}</span>
                            <span>{formatQuantity(trade.quantity)}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null
              }
            />
          ))}
        </div>

        <div className="phone-stock-book-depth-row">
          <button
            type="button"
            data-testid="phone-book-depth-toggle"
            className="phone-stock-depth-toggle"
            aria-pressed={depth === 10}
            onClick={onToggleDepth}
          >
            {depth === 10 ? "화면에 맞추기" : "10단 모두 보기"}
          </button>
        </div>
      </div>
    </>
  );
}

function BookPriceButton({
  price,
  lastPrice,
  previousClose,
  onSelectAlertPrice,
}: {
  readonly price: number;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly onSelectAlertPrice?: (price: number) => void;
}) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressOrigin = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const longPressed = useRef(false);

  const rate =
    previousClose !== null && previousClose > 0
      ? ((price - previousClose) / previousClose) * 100
      : null;
  const priceDir = rate === null ? "flat" : direction(rate);
  const isLast = lastPrice !== null && price === lastPrice;

  const cancelLongPress = () => {
    if (pressTimer.current !== null) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressOrigin.current = null;
  };

  useEffect(() => cancelLongPress, []);

  return (
    <button
      type="button"
      data-price={price}
      className={isLast ? "phone-stock-book-price-btn phone-stock-book-price-now" : "phone-stock-book-price-btn"}
      onPointerDown={(event) => {
        longPressed.current = false;
        if (!onSelectAlertPrice) return;
        cancelLongPress();
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        pressTimer.current = setTimeout(() => {
          pressTimer.current = null;
          longPressed.current = true;
          onSelectAlertPrice(price);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(event) => {
        if (!pressOrigin.current) return;
        const dx = Math.abs(event.clientX - pressOrigin.current.x);
        const dy = Math.abs(event.clientY - pressOrigin.current.y);
        if (dx > LONG_PRESS_MOVE_PX || dy > LONG_PRESS_MOVE_PX) cancelLongPress();
      }}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onContextMenu={(event) => {
        if (!onSelectAlertPrice) return;
        event.preventDefault();
        cancelLongPress();
        longPressed.current = true;
        onSelectAlertPrice(price);
      }}
      onClick={() => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        onSelectAlertPrice?.(price);
      }}
    >
      <strong className={`text-m font-[600] leading-tight ${DIR_CLASS[priceDir]}`}>
        {formatPrice(price, false)}
      </strong>
      {rate !== null && (
        <small className={`text-xs leading-tight ${DIR_CLASS[priceDir]}`}>
          {formatPercent(rate)}
        </small>
      )}
    </button>
  );
}

function AskLevelCells({
  level,
  maxQty,
  lastPrice,
  previousClose,
  onSelectAlertPrice,
  sidePanel,
}: {
  readonly level: BookLevel;
  readonly maxQty: number;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly onSelectAlertPrice?: (price: number) => void;
  readonly sidePanel: React.ReactNode;
}) {
  const ratio = Math.min(100, Math.round((level.quantity / maxQty) * 100));
  return (
    <>
      <div
        data-book-row="ask"
        data-price={level.price}
        className="phone-stock-book-cell phone-stock-book-ask"
      >
        <span
          aria-hidden="true"
          className="phone-stock-book-bar phone-stock-book-bar-ask"
          style={{ width: `${ratio}%` }}
        />
        <span className="phone-stock-book-qty">{formatQuantity(level.quantity)}</span>
      </div>
      <BookPriceButton
        price={level.price}
        lastPrice={lastPrice}
        previousClose={previousClose}
        onSelectAlertPrice={onSelectAlertPrice}
      />
      {sidePanel}
    </>
  );
}

function BidLevelCells({
  level,
  maxQty,
  lastPrice,
  previousClose,
  onSelectAlertPrice,
  sidePanel,
}: {
  readonly level: BookLevel;
  readonly maxQty: number;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly onSelectAlertPrice?: (price: number) => void;
  readonly sidePanel: React.ReactNode;
}) {
  const ratio = Math.min(100, Math.round((level.quantity / maxQty) * 100));
  return (
    <>
      {sidePanel}
      <BookPriceButton
        price={level.price}
        lastPrice={lastPrice}
        previousClose={previousClose}
        onSelectAlertPrice={onSelectAlertPrice}
      />
      <div
        data-book-row="bid"
        data-price={level.price}
        className="phone-stock-book-cell phone-stock-book-bid"
      >
        <span
          aria-hidden="true"
          className="phone-stock-book-bar phone-stock-book-bar-bid"
          style={{ width: `${ratio}%` }}
        />
        <span className="phone-stock-book-qty">{formatQuantity(level.quantity)}</span>
      </div>
    </>
  );
}
