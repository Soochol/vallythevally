import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type RefObject, memo, useEffect, useRef, useState } from "react";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { formatPercent } from "../../lib/format";
import { viForExpected } from "../../stores/expectedHistory";
import { quoteBook } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { useSymbolVi } from "../../stores/symbolVi";
import { useVenue } from "../../stores/ui";
import { useWatchQuote } from "../../stores/watchQuote";
import { useBookFeed } from "../book/useBookFeed";
import { CloseIcon, GripIcon, RetryIcon } from "../../ui/icons";
import { feedDownText } from "../market-window/feedStatus";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { openResultInCell } from "../screener/resultActions";
import { useWindowVisible } from "../workspace/windowVisibility";
import type { TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";

export const TAPE_CARD_DRAG_MIME = "application/x-vally-tape-card";

export function priceToneClass(price: number, prevClose: number | null): string {
  if (prevClose === null || prevClose <= 0) return "";
  if (price > prevClose) return "tm-up";
  if (price < prevClose) return "tm-down";
  return "";
}

export function tapeRejectedMessage(code: SubErrorCode): string {
  switch (code) {
    case "realtime_limit":
      return "실시간 슬롯 한도 초과로 갱신이 제한됩니다";
    case "unknown_symbol":
      return "조회할 수 없는 종목입니다";
    case "kiwoom_unavailable":
      return "실시간 호가 서버에 연결할 수 없습니다";
    case "bad_request":
      return "잘못된 호가 구독 요청입니다";
  }
}

function rateOf(price: number, prevClose: number | null): number | null {
  if (prevClose === null || prevClose <= 0) return null;
  return ((price - prevClose) / prevClose) * 100;
}

export interface TapeCardProps {
  readonly code: SymbolCode;
  readonly index: number;
  readonly total: number;
  readonly windowId: WindowId;
  readonly scrollRoot: RefObject<HTMLDivElement | null>;
  readonly depth: number;
  readonly rowHeight: number;
  readonly show: TapeMatrixShow;
  readonly selected: boolean;
  readonly editMode: boolean;
  readonly dragging: boolean;
  readonly dragOver: boolean;
  readonly onMove: (from: number, to: number) => void;
  readonly onReplaceRequest: (code: SymbolCode, name: string, anchor: HTMLElement) => void;
  readonly onRemove: (code: SymbolCode, name: string) => void;
  readonly onCardDragStart: (code: SymbolCode) => void;
  readonly onCardDragOver: (code: SymbolCode) => void;
  readonly onCardDrop: (targetCode: SymbolCode) => void;
  readonly onCardDragEnd: () => void;
}

interface LadderRowProps {
  readonly level: BookLevel | null;
  readonly side: "ask" | "bid";
  readonly firstBid: boolean;
  readonly maxQty: number;
  readonly prevClose: number | null;
  readonly lastPrice: number | null;
  readonly expectedPrice: number | null;
  readonly showRate: boolean;
}

function LadderRow({
  level,
  side,
  firstBid,
  maxQty,
  prevClose,
  lastPrice,
  expectedPrice,
  showRate,
}: LadderRowProps) {
  if (level === null) {
    return (
      <div className="tm-lvl" data-empty="" data-first-bid={firstBid ? "" : undefined}>
        <span />
        <span className="tm-px">·</span>
        <span />
      </div>
    );
  }
  const scale = maxQty > 0 ? Math.min(1, Math.max(0, level.quantity / maxQty)) : 0;
  const qtyText = level.quantity > 0 ? formatQuantity(level.quantity) : "–";
  const levelRate = showRate ? rateOf(level.price, prevClose) : null;
  const isCurrent = lastPrice !== null && level.price === lastPrice;
  const isExpected = expectedPrice !== null && level.price === expectedPrice;
  const qtyCell = (
    <span className={side === "ask" ? "tm-bar-wrap tm-bar-wrap-ask" : "tm-bar-wrap tm-bar-wrap-bid"}>
      <i
        className={side === "ask" ? "tm-bar-ask" : "tm-bar-bid"}
        style={{ transform: `scaleX(${scale})` }}
        aria-hidden="true"
      />
      <span className="tm-qty">{qtyText}</span>
    </span>
  );

  return (
    <div
      className="tm-lvl"
      data-current={isCurrent ? "" : undefined}
      data-first-bid={firstBid ? "" : undefined}
      data-expected={isExpected ? "" : undefined}
    >
      {side === "ask" ? qtyCell : <span />}
      <span className={`tm-px ${priceToneClass(level.price, prevClose)}`}>
        <b className="tm-px-val">{formatQuantity(level.price)}</b>
        {showRate && levelRate !== null && <small className="tm-px-rate">{formatPercent(levelRate)}</small>}
      </span>
      {side === "bid" ? qtyCell : <span />}
    </div>
  );
}

export const TapeCard = memo(function TapeCard({
  code,
  index,
  total,
  windowId,
  scrollRoot,
  depth,
  rowHeight,
  show,
  selected,
  editMode,
  dragging,
  dragOver,
  onMove,
  onReplaceRequest,
  onRemove,
  onCardDragStart,
  onCardDragOver,
  onCardDrop,
  onCardDragEnd,
}: TapeCardProps) {
  const queryClient = useQueryClient();
  const venue = useVenue();
  const windowVisible = useWindowVisible();
  const cardRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { root: scrollRoot.current, rootMargin: "100px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  const active = windowVisible && inView;
  useEffect(() => (active ? quoteBook.lease([code]) : undefined), [code, active]);

  const info = useSymbolInfo(code).data;
  const watchQuote = useWatchQuote(code);
  const feed = useBookFeed(code, venue, null, active, { summary: false });
  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const [nowSeconds, setNowSeconds] = useState<UnixSeconds>(() => Math.floor(serverNow(serverTimeOrigin) / 1000));
  useEffect(() => {
    if (!active || venue !== "combined" || !nxtVi?.active) return;
    setNowSeconds(Math.floor(serverNow(serverTimeOrigin) / 1000));
    const timer = setInterval(() => setNowSeconds(Math.floor(serverNow(serverTimeOrigin) / 1000)), 1_000);
    return () => clearInterval(timer);
  }, [active, venue, nxtVi?.active, serverTimeOrigin]);

  const view = feed.book.phase === "empty" ? null : feed.book.view;
  const activeVi = viForExpected(venue, krxVi, nxtVi, nowSeconds, view?.t ?? null);
  const viActive = activeVi?.active === true;
  const rawAsks = view?.asks ?? [];
  const rawBids = view?.bids ?? [];
  const hasLevels = rawAsks.length > 0 || rawBids.length > 0;
  const filteredAsks = show.skip ? rawAsks.filter((level) => level.quantity > 0) : rawAsks;
  const filteredBids = show.skip ? rawBids.filter((level) => level.quantity > 0) : rawBids;
  const visibleAsks = filteredAsks.slice(0, depth);
  const visibleBids = filteredBids.slice(0, depth);

  let maxQty = 1;
  for (const level of visibleAsks) if (level.quantity > maxQty) maxQty = level.quantity;
  for (const level of visibleBids) if (level.quantity > maxQty) maxQty = level.quantity;

  const quote = watchQuote.quote;
  const lastPrice = quote?.price ?? feed.lastPrice;
  const quotePrevClose = quote !== undefined && quote.price - quote.change > 0 ? quote.price - quote.change : null;
  const prevClose = quotePrevClose ?? feed.previousClose;
  const rate = quote !== undefined ? quote.changeRate : lastPrice !== null ? rateOf(lastPrice, prevClose) : null;
  const headTone = rate !== null && rate > 0 ? "tm-up" : rate !== null && rate < 0 ? "tm-down" : "";

  const expected = view?.expected ?? null;
  const expectedPrice = show.vi && expected !== null ? expected.price : null;
  const expectedRate = expected !== null ? rateOf(expected.price, prevClose) : null;

  const askTotal = view?.totalAsk ?? 0;
  const bidTotal = view?.totalBid ?? 0;
  const totalSum = askTotal + bidTotal;
  const askPct = totalSum > 0 ? (askTotal / totalSum) * 100 : 50;
  const bidPct = 100 - askPct;

  const disconnectedText = feed.downReason === "connection_limit" ? feedDownText(null, feed.downReason) : "실시간 끊김";
  const name = info?.name ?? code;

  const handleCardClick = (event: MouseEvent<HTMLElement>) => {
    if (editMode) return;
    if ((event.target as HTMLElement).closest("button")) return;
    void openResultInCell(queryClient, code, windowId);
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (editMode) return;
    if (event.key === "Enter" && event.target === event.currentTarget) {
      void openResultInCell(queryClient, code, windowId);
    }
  };

  const handleDragStart = (event: DragEvent<HTMLElement>) => {
    if (!editMode) return;
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(TAPE_CARD_DRAG_MIME, code);
    }
    onCardDragStart(code);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!editMode) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    onCardDragOver(code);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (!editMode) return;
    event.preventDefault();
    event.stopPropagation();
    onCardDrop(code);
  };

  const handleDragEnd = (event: DragEvent<HTMLElement>) => {
    if (!editMode) return;
    event.stopPropagation();
    onCardDragEnd();
  };

  const askSlots: (BookLevel | null)[] = [];
  for (let i = depth - 1; i >= 0; i--) askSlots.push(visibleAsks[i] ?? null);
  const bidSlots: (BookLevel | null)[] = [];
  for (let i = 0; i < depth; i++) bidSlots.push(visibleBids[i] ?? null);

  const badgeLabel = show.vi ? (viActive ? "VI" : expected !== null ? "예상" : null) : null;
  const showExpectedBar = show.vi && (viActive || expected !== null);
  const cardStyle = {
    "--tm-rh": `${rowHeight}px`,
    "--tm-depth": String(depth),
  } as CSSProperties;

  return (
    <article
      ref={cardRef}
      className="tm-card"
      data-testid={`tape-card-${code}`}
      data-code={code}
      data-selected={selected && !editMode ? "" : undefined}
      data-rate={show.rate ? "" : undefined}
      data-nobars={show.bars ? undefined : ""}
      data-stale={!feed.connected && hasLevels ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      data-drag-over={dragOver ? "" : undefined}
      draggable={editMode}
      style={cardStyle}
      tabIndex={0}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragEnd={handleDragEnd}
    >
      <header className="tm-card-head">
        {editMode && (
          <span className="tm-card-act tm-card-grip" title="끌어서 순서 바꾸기">
            <GripIcon size={12} />
          </span>
        )}
        <span className="tm-card-title" title={`${name} (${code})`}>{name}</span>
        {!editMode && badgeLabel !== null && <span className="tm-card-badge" data-testid={`tape-badge-${code}`}>{badgeLabel}</span>}
        <span className="tm-card-spacer" />
        {editMode ? (
          <>
            <button
              type="button"
              className="tm-card-act"
              data-testid={`tape-move-prev-${code}`}
              aria-label="앞으로 이동"
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="tm-card-act"
              data-testid={`tape-move-next-${code}`}
              aria-label="뒤로 이동"
              disabled={index === total - 1}
              onClick={() => onMove(index, index + 1)}
            >
              ›
            </button>
            <button
              type="button"
              className="tm-card-act"
              data-testid={`tape-replace-${code}`}
              title="종목 교체"
              aria-label={`${name} 교체`}
              onClick={(event) => onReplaceRequest(code, name, event.currentTarget)}
            >
              <RetryIcon size={12} />
            </button>
            <button
              type="button"
              className="tm-card-act"
              data-testid={`tape-remove-${code}`}
              title="삭제"
              aria-label={`${name} 삭제`}
              onClick={() => onRemove(code, name)}
            >
              <CloseIcon size={12} />
            </button>
          </>
        ) : (
          <>
            <span className={`tm-card-price ${headTone}`}>
              {lastPrice !== null ? formatQuantity(lastPrice) : "—"}
            </span>
            {rate !== null && <span className={`tm-card-rate ${headTone}`}>{formatPercent(rate)}</span>}
          </>
        )}
      </header>
      {showExpectedBar && (
        <div className="tm-card-exp" data-testid={`tape-expected-${code}`}>
          <span>
            {viActive && expected !== null ? (
              <>
                VI 발동 · 예상 <b>{formatQuantity(expected.price)}</b>
                {expectedRate !== null ? ` ${formatPercent(expectedRate)}` : ""} · {formatQuantity(expected.qty)}주
              </>
            ) : viActive ? (
              "VI 발동"
            ) : expected !== null ? (
              <>
                예상체결 <b>{formatQuantity(expected.price)}</b>
                {expectedRate !== null ? ` ${formatPercent(expectedRate)}` : ""} · {formatQuantity(expected.qty)}주
              </>
            ) : null}
          </span>
        </div>
      )}
      <div className="tm-book">
        {!hasLevels ? (
          feed.snapshotFailed ? (
            <div className="tm-book-empty tm-book-error" data-testid={`tape-error-${code}`}>
              <span>받지 못했습니다</span>
              <button type="button" className="btn btn-sm" onClick={feed.retry}>다시 시도</button>
            </div>
          ) : feed.rejected !== null && feed.rejected !== "realtime_limit" ? (
            <div className="tm-book-empty">{tapeRejectedMessage(feed.rejected)}</div>
          ) : feed.rejected === null && !feed.connected ? (
            <div className="tm-book-empty">연결 대기 중</div>
          ) : (
            <div className="tm-book-empty">호가 대기 중</div>
          )
        ) : (
          <>
            {askSlots.map((level, index) => (
              <LadderRow
                key={`a-${index}`}
                level={level}
                side="ask"
                firstBid={false}
                maxQty={maxQty}
                prevClose={prevClose}
                lastPrice={lastPrice}
                expectedPrice={expectedPrice}
                showRate={show.rate}
              />
            ))}
            {bidSlots.map((level, index) => (
              <LadderRow
                key={`b-${index}`}
                level={level}
                side="bid"
                firstBid={index === 0}
                maxQty={maxQty}
                prevClose={prevClose}
                lastPrice={lastPrice}
                expectedPrice={expectedPrice}
                showRate={show.rate}
              />
            ))}
          </>
        )}
      </div>
      {feed.rejected !== null ? (
        <div
          className="tm-card-status"
          data-testid={feed.rejected === "realtime_limit" ? `tape-limit-${code}` : `tape-rejected-${code}`}
        >
          <span>{tapeRejectedMessage(feed.rejected)}</span>
        </div>
      ) : !feed.connected ? (
        <div className="tm-card-status" data-testid={`tape-disconnected-${code}`}>
          <span>{disconnectedText}</span>
        </div>
      ) : show.totals ? (
        <div className="tm-card-foot" data-testid={`tape-totals-${code}`}>
          <div className="tm-ratio-bar" aria-hidden="true">
            <i className="tm-ratio-ask" style={{ width: `${askPct}%` }} />
            <i className="tm-ratio-bid" style={{ width: `${bidPct}%` }} />
          </div>
          <span className="tm-foot-side">
            <span className="tm-foot-label">매도</span>
            <b className="tm-down">{formatQuantity(askTotal)}</b>
          </span>
          <span className="tm-foot-mid">
            {totalSum > 0 ? `매수 ${Math.round(bidPct)}%` : "—"}
          </span>
          <span className="tm-foot-side">
            <b className="tm-up">{formatQuantity(bidTotal)}</b>
            <span className="tm-foot-label">매수</span>
          </span>
        </div>
      ) : null}
    </article>
  );
});
