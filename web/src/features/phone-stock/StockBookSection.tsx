import { useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { tradingHoursForTime } from "../../lib/marketSession";
import { isIndexCode } from "../../lib/symbol";
import { type CallAuctionViewState, useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { activeCallAuction, isKrxCloseFilledOnDay, kstDayOf } from "../../stores/expectedHistory";
import { marketSocket } from "../../stores/realtime";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { useSymbolVi } from "../../stores/symbolVi";
import { useVenue } from "../../stores/ui";
import type { ViViewState } from "../../stores/viSession";
import { type BookView, stripTotals } from "../book/bookModel";
import { visibleAfterHours } from "../book/sessionWindows";
import { useBookFeed } from "../book/useBookFeed";
import { useClosingBook } from "../book/useClosingDepth";
import { useBookReplay, useBookReplayEnabled } from "../book-replay/useBookReplay";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { resolveLadderMarket } from "../market-window/ladderMarket";
import { MarketStatusSlot, ReplayOrClosingLine } from "../market-window/MarketStatusBar";
import { useShownVenue } from "../market-window/useShownVenue";
import { useExpectedSessions } from "../market-window/useLadderView";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { VenueFallbackBadge } from "../venue/VenuePicker";
import { ColHead } from "../ui/ColHead";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 10;

export interface StockBookSectionProps {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly liveActive: boolean;
  readonly depth: 5 | 10;
  readonly onToggleDepth: () => void;
  readonly onPriceLongPress?: (price: number) => void;
}

export function StockBookSection({
  cellId,
  code,
  info,
  liveActive,
  depth,
  onToggleDepth,
  onPriceLongPress,
}: StockBookSectionProps) {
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
      <div
        className="phone-stock-book-wrap"
        data-testid="phone-book-body"
      >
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
      onPriceLongPress={onPriceLongPress}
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
  onPriceLongPress,
}: StockBookSectionProps & { readonly replay: ReturnType<typeof useBookReplay> }) {
  const appVenue = useVenue();
  const venue = useShownVenue(code);
  const replayEnabled = useBookReplayEnabled(code, cellId);
  const liveBookEnabled = liveActive && replay.kind === "live";

  const feed = useBookFeed(code, venue, null, liveBookEnabled, { nxtEnabled: info?.nxtEnabled });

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
        depth={depth}
        showVenueFallback={venue !== appVenue && replay.kind === "live"}
        failed={feed.snapshotFailed}
        replayReason={replay.kind === "none" ? replay.reason : null}
        onRetry={feed.retry}
        onToggleDepth={onToggleDepth}
        onPriceLongPress={onPriceLongPress}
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
  depth,
  showVenueFallback,
  failed,
  replayReason,
  onRetry,
  onToggleDepth,
  onPriceLongPress,
  viState,
  auctionState,
}: {
  readonly view: BookView | null;
  readonly afterHours: { readonly askQty: number; readonly bidQty: number } | null;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly depth: 5 | 10;
  readonly showVenueFallback: boolean;
  readonly failed: boolean;
  readonly replayReason: string | null;
  readonly onRetry: () => void;
  readonly onToggleDepth: () => void;
  readonly onPriceLongPress?: (price: number) => void;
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

  return (
    <>
      <div className="ph-head-slot">
        {expectedActive ? (
          <ExpectedHeaderBar
            viState={viState}
            auctionState={auctionState}
            previousClose={previousClose}
            variant="book"
          />
        ) : (
          <ColHead
            data-surface="phone"
            className="phone-stock-book-colhead"
            role="row"
            data-testid="phone-book-colhead"
          >
            <span role="columnheader" className="text-right">매도잔량</span>
            <span role="columnheader" className="text-center">호가</span>
            <span role="columnheader" className="text-left">매수잔량</span>
          </ColHead>
        )}
      </div>

      <div className="phone-stock-book-scroll num" data-testid="phone-book-ladder">
        {asks.map((level) => (
          <StockBookLevelRow
            key={`ask-${level.price}`}
            side="ask"
            level={level}
            maxQty={maxQty}
            lastPrice={lastPrice}
            previousClose={previousClose}
            onPriceLongPress={onPriceLongPress}
          />
        ))}
        {bids.map((level) => (
          <StockBookLevelRow
            key={`bid-${level.price}`}
            side="bid"
            level={level}
            maxQty={maxQty}
            lastPrice={lastPrice}
            previousClose={previousClose}
            onPriceLongPress={onPriceLongPress}
          />
        ))}
      </div>

      <div className="phone-stock-book-foot num" data-testid="phone-book-totals">
        <div className="phone-stock-book-total-side">
          <span className="text-xs text-text-3">매도 총잔량</span>
          <strong className="font-[600] text-down">
            {totals.ask === null ? "—" : formatQuantity(totals.ask)}
          </strong>
        </div>
        <div className="phone-stock-book-foot-mid">
          {showVenueFallback && <VenueFallbackBadge />}
          <button
            type="button"
            className="phone-stock-depth-btn"
            aria-pressed={depth === 10}
            onClick={onToggleDepth}
          >
            {depth === 10 ? "5단계" : "10단계"}
          </button>
        </div>
        <div className="phone-stock-book-total-side justify-end">
          <span className="text-xs text-text-3">매수 총잔량</span>
          <strong className="font-[600] text-up">
            {totals.bid === null ? "—" : formatQuantity(totals.bid)}
          </strong>
        </div>
      </div>
    </>
  );
}

function StockBookLevelRow({
  side,
  level,
  maxQty,
  lastPrice,
  previousClose,
  onPriceLongPress,
}: {
  readonly side: "ask" | "bid";
  readonly level: BookLevel;
  readonly maxQty: number;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly onPriceLongPress?: (price: number) => void;
}) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressOrigin = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const rate =
    previousClose !== null && previousClose > 0
      ? ((level.price - previousClose) / previousClose) * 100
      : null;
  const priceDir = rate === null ? "flat" : direction(rate);
  const ratio = Math.min(100, Math.round((level.quantity / maxQty) * 100));
  const isLast = lastPrice !== null && level.price === lastPrice;

  const cancelLongPress = () => {
    if (pressTimer.current !== null) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressOrigin.current = null;
  };

  useEffect(() => cancelLongPress, []);

  return (
    <div
      data-book-row={side}
      data-price={level.price}
      className={isLast ? "phone-stock-book-row phone-stock-book-row-last" : "phone-stock-book-row"}
      onPointerDown={(event) => {
        if (!onPriceLongPress) return;
        cancelLongPress();
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        pressTimer.current = setTimeout(() => {
          pressTimer.current = null;
          onPriceLongPress(level.price);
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
        if (!onPriceLongPress) return;
        event.preventDefault();
        cancelLongPress();
        onPriceLongPress(level.price);
      }}
    >
      <div className="phone-stock-book-cell phone-stock-book-ask">
        {side === "ask" && (
          <>
            <span aria-hidden="true" className="phone-stock-book-bar phone-stock-book-bar-ask" style={{ width: `${ratio}%` }} />
            <span className="phone-stock-book-qty">{formatQuantity(level.quantity)}</span>
          </>
        )}
      </div>
      <div className="phone-stock-book-price">
        <strong className={`text-m font-[600] leading-tight ${DIR_CLASS[priceDir]}`}>
          {formatPrice(level.price, false)}
        </strong>
        {rate !== null && (
          <span className={`text-xs leading-tight ${DIR_CLASS[priceDir]}`}>
            {formatPercent(rate)}
          </span>
        )}
      </div>
      <div className="phone-stock-book-cell phone-stock-book-bid">
        {side === "bid" && (
          <>
            <span aria-hidden="true" className="phone-stock-book-bar phone-stock-book-bar-bid" style={{ width: `${ratio}%` }} />
            <span className="phone-stock-book-qty">{formatQuantity(level.quantity)}</span>
          </>
        )}
      </div>
    </div>
  );
}
