import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type MouseEvent, type RefObject, memo, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { formatPercent } from "../../lib/format";
import { tradingHoursForTime } from "../../lib/marketSession";
import { VENUE_LABEL, shownVenue } from "../../lib/venue";
import { useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { isKrxCloseFilledOnDay, kstDayOf, viForExpected } from "../../stores/expectedHistory";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { useExpectedQuote } from "../../stores/liveExpected";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useSymbolVi } from "../../stores/symbolVi";
import { useVenue } from "../../stores/ui";
import { useWatchQuote } from "../../stores/watchQuote";
import { useBookFeed } from "../book/useBookFeed";
import { CloseIcon, RetryIcon } from "../../ui/icons";
import type { ShownRejection } from "../../feed/shownRejection";
import { useShownRejection } from "../market-window/feedStatus";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { openResultInCell } from "../screener/resultActions";
import { useLiveGate } from "../workspace/windowVisibility";
import type { TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import { TAPE_DEPTH } from "./tapeGridLayout";
import { focusTapeCell } from "./tapeCellSearch";
import { clearTapeCell } from "./tapeGridActions";
import { TapeDropLabel } from "./TapeDropLabel";
import { useTapeCellDrop } from "./useTapeCellDrop";
import { useVenueLastTrade } from "./useVenueLastTrade";

function priceToneClass(price: number, prevClose: number | null): string {
  if (prevClose === null || prevClose <= 0) return "";
  if (price > prevClose) return "tm-up";
  if (price < prevClose) return "tm-down";
  return "";
}

function tapeRejectedMessage(code: ShownRejection): string {
  switch (code) {
    case "realtime_limit":
      return "실시간 슬롯 한도 초과로 갱신이 제한됩니다";
    case "unknown_symbol":
      return "조회할 수 없는 종목입니다";
    case "bad_request":
      return "잘못된 호가 구독 요청입니다";
  }
}

function rateOf(price: number, prevClose: number | null): number | null {
  if (prevClose === null || prevClose <= 0) return null;
  return ((price - prevClose) / prevClose) * 100;
}

interface TapeCellProps {
  readonly windowId: WindowId;
  readonly index: number;
  readonly symbol: SymbolCode;
  readonly venue: Venue | undefined;
  readonly scrollRoot: RefObject<HTMLDivElement | null>;
  readonly rowHeight: number;
  readonly show: TapeMatrixShow;
  readonly selected: boolean;
  readonly onVenueMenu: (index: number, anchor: HTMLElement) => void;
}

interface LadderRowProps {
  readonly level: BookLevel | null;
  readonly side: "ask" | "bid";
  readonly maxQty: number;
  readonly prevClose: number | null;
  readonly lastPrice: number | null;
  readonly expectedPrice: number | null;
  readonly showRate: boolean;
}

function LadderRow({
  level,
  side,
  maxQty,
  prevClose,
  lastPrice,
  expectedPrice,
  showRate,
}: LadderRowProps) {
  if (level === null) {
    return (
      <div className="tm-lvl" data-empty="">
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

export const TapeCell = memo(function TapeCell({
  windowId,
  index,
  symbol: code,
  venue: cellVenue,
  scrollRoot,
  rowHeight,
  show,
  selected,
  onVenueMenu,
}: TapeCellProps) {
  const queryClient = useQueryClient();
  const appVenue = useVenue();
  const cellRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== "function");

  useEffect(() => {
    const element = cellRef.current;
    if (!element || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setInView(entry.isIntersecting);
      },
      { root: scrollRoot.current, rootMargin: "0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  const active = useLiveGate(inView);
  const info = useSymbolInfo(code).data;
  const servedVenue: Venue = shownVenue(code, appVenue, info) ?? "combined";
  const shown: Venue = shownVenue(code, cellVenue ?? appVenue, info) ?? "combined";
  const followsQuote = shown === servedVenue;
  useEffect(() => (active && followsQuote ? quoteBook.lease([code]) : undefined), [code, active, followsQuote]);

  const feedClosed = useSymbolRegularClosed(code);
  const watchQuote = useWatchQuote(code);
  const lastTrade = useVenueLastTrade(code, shown, active && !followsQuote);
  const feed = useBookFeed(code, shown, followsQuote ? null : lastTrade, active, { summary: !followsQuote, nxtEnabled: info?.nxtEnabled });
  const rejection = useShownRejection(feed.rejected, feedClosed);
  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const nowSeconds = useMarketSessionSeconds(active, shown === "combined" && nxtVi?.active === true);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(nowSeconds, tradingHours);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(nowSeconds), active && shown === "combined");
  const krxClosed = isKrxCloseFilledOnDay(krxClosedAt, nowSeconds, hours);

  const view = feed.book.phase === "empty" ? null : feed.book.view;
  const frameKrxClosed = krxClosed && krxClosedAt !== null && view !== null && view.t !== null && view.t >= krxClosedAt;
  const activeVi = viForExpected(shown, krxVi, nxtVi, nowSeconds, view?.t ?? null, krxClosed, frameKrxClosed, hours);
  const viActive = activeVi?.active === true;
  const rawAsks = view?.asks ?? [];
  const rawBids = view?.bids ?? [];
  const hasLevels = rawAsks.length > 0 || rawBids.length > 0;
  const filteredAsks = show.skip ? rawAsks.filter((level) => level.quantity > 0) : rawAsks;
  const filteredBids = show.skip ? rawBids.filter((level) => level.quantity > 0) : rawBids;
  const visibleAsks = filteredAsks.slice(0, TAPE_DEPTH);
  const visibleBids = filteredBids.slice(0, TAPE_DEPTH);

  let maxQty = 1;
  for (const level of visibleAsks) if (level.quantity > maxQty) maxQty = level.quantity;
  for (const level of visibleBids) if (level.quantity > maxQty) maxQty = level.quantity;

  const served = tradedQuoteOf(watchQuote);
  const quote = followsQuote && served !== undefined && (served.venue === null || served.venue === shown) ? served : undefined;
  const lastPrice = quote?.price ?? feed.lastPrice;
  const quotePrevClose = quote !== undefined && quote.price - quote.change > 0 ? quote.price - quote.change : null;
  const tradedPrevClose = lastTrade !== null && feed.lastPriceAt === lastTrade.t ? lastTrade.previousClose : null;
  const prevClose = quotePrevClose ?? tradedPrevClose ?? feed.previousClose;
  const rate = quote !== undefined ? quote.changeRate : lastPrice !== null ? rateOf(lastPrice, prevClose) : null;
  const ownExpected = useExpectedQuote(code, shown, active && !followsQuote);
  const followedExpected = followsQuote && watchQuote.quote?.source === "expected" && (watchQuote.quote.venue === null || watchQuote.quote.venue === shown) ? watchQuote.quote : null;
  const expectedQuote = followedExpected ?? ownExpected;
  const headPrice = expectedQuote?.price ?? lastPrice;
  const headRate = expectedQuote?.changeRate ?? rate;
  const headTone = headRate !== null && headRate > 0 ? "tm-up" : headRate !== null && headRate < 0 ? "tm-down" : "";

  const expected = view?.expected ?? null;
  const expectedPrice = show.vi && expected !== null ? expected.price : null;
  const expectedRate = expected !== null ? rateOf(expected.price, prevClose) : null;

  const askTotal = view?.totalAsk ?? 0;
  const bidTotal = view?.totalBid ?? 0;
  const totalSum = askTotal + bidTotal;
  const askPct = totalSum > 0 ? (askTotal / totalSum) * 100 : 50;
  const bidPct = 100 - askPct;

  const name = info?.name ?? code;
  const number = index + 1;
  const venueChosen = cellVenue !== undefined;
  const venueFallback = cellVenue === "nxt" && shown !== "nxt";
  const venueTitle = venueChosen
    ? `이 칸의 거래소: ${VENUE_LABEL[cellVenue]} 고정${venueFallback ? " (NXT 거래 없음, 통합으로 표시)" : ""}`
    : `이 칸의 거래소: 앱 전체를 따름 (${VENUE_LABEL[shown]})`;

  const dropped = useTapeCellDrop(cellRef, windowId, index);
  const dragProps = symbolDragProps({ code, name, sourceWindow: windowId, cell: { index, ...(cellVenue !== undefined ? { venue: cellVenue } : {}) } });

  const openSearch = () => useSelectionStore.getState().openTapeCellSearch({ windowId, index });

  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    void openResultInCell(queryClient, code, windowId);
  };

  const askSlots: (BookLevel | null)[] = [];
  for (let i = TAPE_DEPTH - 1; i >= 0; i--) askSlots.push(visibleAsks[i] ?? null);
  const bidSlots: (BookLevel | null)[] = [];
  for (let i = 0; i < TAPE_DEPTH; i++) bidSlots.push(visibleBids[i] ?? null);

  const badgeLabel = show.vi ? (viActive ? "VI" : expected !== null ? "예상" : null) : null;
  const showExpectedBar = show.vi && (viActive || expected !== null);
  const cellStyle = { "--tm-rh": `${rowHeight}px` } as CSSProperties;

  return (
    <article
      ref={cellRef}
      className="win-card tm-card"
      data-testid={`tape-cell-${index}`}
      data-tape-cell={index}
      data-tape-window={windowId}
      data-state="filled"
      data-code={code}
      data-venue={shown}
      data-venue-chosen={venueChosen ? cellVenue : undefined}
      data-selected={selected ? "" : undefined}
      data-rate={show.rate ? "" : undefined}
      data-nobars={show.bars ? undefined : ""}
      data-drop-over={dropped ? "" : undefined}
      aria-label={`${number}번 칸 ${name}`}
      style={cellStyle}
      tabIndex={0}
      onClick={handleClick}
      {...dragProps}
    >
      <header className="tm-card-head">
        <span className="tm-card-title" title={name}>{name}</span>
        <button
          type="button"
          className="tm-venue"
          data-testid={`tape-venue-${index}`}
          data-chosen={venueChosen || venueFallback ? "" : undefined}
          aria-haspopup="menu"
          aria-label={`${number}번 칸 거래소 ${VENUE_LABEL[shown]}`}
          title={venueTitle}
          onClick={(event) => onVenueMenu(index, event.currentTarget)}
        >
          {VENUE_LABEL[shown]}
        </button>
        {badgeLabel !== null && <span className="tm-card-badge" data-testid={`tape-badge-${index}`}>{badgeLabel}</span>}
        <span className="tm-card-spacer" />
        <span className="tm-quote">
          <span className={`tm-card-price ${headTone}`} data-testid={`tape-price-${index}`}>
            {headPrice !== null ? formatQuantity(headPrice) : "—"}
            {expectedQuote !== null && <span aria-hidden="true" title="예상체결가">*</span>}
          </span>
          {expectedQuote !== null && <span className="sr-only">예상체결</span>}
          {headRate !== null && <span className={`tm-card-rate ${headTone}`} data-testid={`tape-rate-${index}`}>{formatPercent(headRate)}</span>}
        </span>
        <span className="tm-actions">
          <button
            type="button"
            className="tm-card-act"
            data-testid={`tape-change-${index}`}
            title="종목 바꾸기"
            aria-label={`${name} 바꾸기`}
            onClick={openSearch}
          >
            <RetryIcon size={12} />
          </button>
          <button
            type="button"
            className="tm-card-act"
            data-testid={`tape-clear-${index}`}
            title="칸 비우기"
            aria-label={`${name} 빼기`}
            onClick={() => {
              clearTapeCell(queryClient, windowId, index);
              focusTapeCell({ windowId, index });
            }}
          >
            <CloseIcon size={12} />
          </button>
        </span>
      </header>
      {showExpectedBar && (
        <div className="tm-card-exp" data-testid={`tape-expected-${index}`}>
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
            <div className="tm-book-empty tm-book-error" data-testid={`tape-error-${index}`}>
              <span>받지 못했습니다</span>
              <button type="button" className="btn btn-sm" onClick={feed.retry}>다시 시도</button>
            </div>
          ) : rejection !== null && rejection !== "realtime_limit" ? (
            <div className="tm-book-empty">{tapeRejectedMessage(rejection)}</div>
          ) : (
            <div className="tm-book-empty">호가 대기 중</div>
          )
        ) : (
          <>
            {askSlots.map((level, slot) => (
              <LadderRow
                key={`a-${slot}`}
                level={level}
                side="ask"
                maxQty={maxQty}
                prevClose={prevClose}
                lastPrice={lastPrice}
                expectedPrice={expectedPrice}
                showRate={show.rate}
              />
            ))}
            {bidSlots.map((level, slot) => (
              <LadderRow
                key={`b-${slot}`}
                level={level}
                side="bid"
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
      {rejection !== null ? (
        <div
          className="tm-card-status"
          data-testid={rejection === "realtime_limit" ? `tape-limit-${index}` : `tape-rejected-${index}`}
        >
          <span>{tapeRejectedMessage(rejection)}</span>
        </div>
      ) : show.totals ? (
        <div className="tm-card-foot" data-testid={`tape-totals-${index}`}>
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
            <span className="tm-foot-label">매수</span>
            <b className="tm-up">{formatQuantity(bidTotal)}</b>
          </span>
        </div>
      ) : null}
      {dropped && <TapeDropLabel currentName={name} />}
    </article>
  );
});
