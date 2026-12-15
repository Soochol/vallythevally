import { useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { direction, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { InfoIcon } from "../../ui/icons";
import { useBookFeed } from "../book/useBookFeed";
import { useClosingBook } from "../book/useClosingDepth";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { useShownVenue } from "../market-window/useShownVenue";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-flat" } as const;
const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

export interface LandscapeBookStripProps {
  readonly code: SymbolCode;
  readonly liveActive: boolean;
  readonly onPriceLongPress: (price: number) => void;
}

export function LandscapeBookStrip({
  code,
  liveActive,
  onPriceLongPress,
}: LandscapeBookStripProps) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);
  const venue = useShownVenue(code);
  const enabled = !isIndex && liveActive && beforeConnect === null;
  const feed = useBookFeed(code, venue, null, enabled);
  const info = useSymbolInfo(code).data;
  const nowSeconds = useMarketSessionSeconds(enabled, false);
  const { book, closingNote } = useClosingBook({
    code,
    venue,
    book: feed.book,
    closingDepth: feed.closingDepth,
    nowSeconds,
    nxtEnabled: info?.nxtEnabled,
    fetchEnabled: enabled,
    showNote: true,
  });

  if (isIndex || beforeConnect !== null) {
    return (
      <aside
        aria-label="가로 호가 띠"
        data-testid="phone-stock-landscape-book"
        className="phone-stock-land-book"
      >
        <EmptyState kind="none" title={isIndex ? "호가 없음" : "연결 안 됨"} />
      </aside>
    );
  }

  const view = book.phase === "empty" ? null : book.view;
  if (view === null) {
    return (
      <aside
        aria-label="가로 호가 띠"
        data-testid="phone-stock-landscape-book"
        className="phone-stock-land-book"
      >
        {feed.snapshotFailed ? (
          <ErrorState message="호가를 불러오지 못했습니다" retry={feed.retry} />
        ) : (
          <Skeleton label="호가 불러오는 중" shape="row" rows={4} />
        )}
      </aside>
    );
  }

  const asks = [...view.asks.slice(0, 5)].reverse();
  const bids = view.bids.slice(0, 5);
  const maxQty = Math.max(1, ...asks.map((l) => l.quantity), ...bids.map((l) => l.quantity));

  return (
    <aside
      aria-label="가로 호가 띠"
      data-testid="phone-stock-landscape-book"
      className="phone-stock-land-book num"
    >
      {closingNote !== null && (
        <div className="phone-stock-land-book-note" role="status" data-testid="phone-land-closing-book">
          <InfoIcon size={12} />
          <span>{closingNote}</span>
        </div>
      )}
      <div className="phone-stock-land-book-list">
        {asks.map((level) => (
          <StripRow
            key={`ask-${level.price}`}
            side="ask"
            level={level}
            maxQty={maxQty}
            previousClose={feed.previousClose}
            onPriceLongPress={onPriceLongPress}
          />
        ))}
        {bids.map((level) => (
          <StripRow
            key={`bid-${level.price}`}
            side="bid"
            level={level}
            maxQty={maxQty}
            previousClose={feed.previousClose}
            onPriceLongPress={onPriceLongPress}
          />
        ))}
      </div>
    </aside>
  );
}

function StripRow({
  side,
  level,
  maxQty,
  previousClose,
  onPriceLongPress,
}: {
  readonly side: "ask" | "bid";
  readonly level: BookLevel;
  readonly maxQty: number;
  readonly previousClose: number | null;
  readonly onPriceLongPress: (price: number) => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const rate = previousClose && previousClose > 0 ? level.price - previousClose : 0;
  const dir = previousClose && previousClose > 0 ? direction(rate) : side === "bid" ? "up" : "down";
  const pct = Math.min(100, Math.round((level.quantity / maxQty) * 100));

  const cancel = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    start.current = null;
  };

  useEffect(() => cancel, []);

  return (
    <div
      data-land-book-row={side}
      data-price={level.price}
      className="phone-stock-land-book-row"
      onPointerDown={(event) => {
        cancel();
        start.current = { x: event.clientX, y: event.clientY };
        timer.current = setTimeout(() => {
          timer.current = null;
          onPriceLongPress(level.price);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        const dx = Math.abs(event.clientX - start.current.x);
        const dy = Math.abs(event.clientY - start.current.y);
        if (dx > MOVE_CANCEL_PX || dy > MOVE_CANCEL_PX) cancel();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(event) => {
        event.preventDefault();
        cancel();
        onPriceLongPress(level.price);
      }}
    >
      <span
        aria-hidden="true"
        className={side === "ask" ? "phone-stock-land-bar phone-stock-land-bar-ask" : "phone-stock-land-bar phone-stock-land-bar-bid"}
        style={{ width: `${pct}%` }}
      />
      <strong className={`relative text-s font-[600] ${DIR_CLASS[dir]}`}>
        {formatPrice(level.price, false)}
      </strong>
      <span className="relative text-xs text-text-2">{formatQuantity(level.quantity)}</span>
    </div>
  );
}
