import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { type BookState, type BookView, regularStrip, type StripTotals } from "../book/bookModel";
import { isNxtAfterAuction, isRegularSession, visibleExpected } from "../book/sessionWindows";
import { DEFAULT_TRADING_HOURS, type TradingHours } from "../../lib/marketSession";
import { isKrxCloseFilledOnDay, viForExpected } from "../../stores/expectedHistory";
import { type ReplayReference, replayReference, type ReplayView } from "../book-replay/replay";
import { buildDefaultLadder, type LadderQuotes, type LadderRow, trimSinglePriceLevels } from "./ladder";
import { type TickRule, tickRuleOf } from "../../lib/tick";

export interface LadderBounds {
  readonly lower: number | null;
  readonly upper: number | null;
}

export interface LadderMarketInput {
  readonly book: BookState;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly fundamentals: Fundamentals | undefined;
  readonly symbolKind: SymbolKind | null;
  readonly replay: ReplayView;
  readonly replayEnabled?: boolean;
  readonly vi: ViState | null;
  readonly nxtVi?: ViState | null;
  readonly venue?: Venue;
  readonly nxtEnabled?: boolean;
  readonly nowSeconds: UnixSeconds;
  readonly skipSpreadGap: boolean;
  readonly awaitingOpening?: boolean;
  readonly krxClosedAt?: UnixSeconds | null;
  readonly tradingHours?: TradingHours;
}

export interface ResolvedLadderMarket {
  readonly liveView: BookView | null;
  readonly view: BookView | null;
  readonly bounds: LadderBounds;
  readonly replayRef: ReplayReference | null;
  readonly replayLocked: boolean;
  readonly regularSession: boolean;
  readonly tickRule: TickRule;
  readonly liveQuotes: LadderQuotes | null;
  readonly pastRows: readonly LadderRow[];
  readonly expected: BookView["expected"];
  readonly activeVi: ViState | null;
  readonly venueVi: ViState | null;
  readonly totals: StripTotals;
  readonly headPrice: number | null;
  readonly headPreviousClose: number | null;
}

export { viForExpected };

export function resolveLadderMarket(input: LadderMarketInput): ResolvedLadderMarket {
  const { book, lastPrice, previousClose, fundamentals, symbolKind, replay, vi, nowSeconds, skipSpreadGap } = input;
  const venue = input.venue ?? "combined";
  const nxtEnabled = input.nxtEnabled ?? false;
  const nxtVi = input.nxtVi ?? null;
  const liveView = book.phase === "empty" ? null : book.view;
  const bounds: LadderBounds = { lower: fundamentals?.lowerLimit ?? null, upper: fundamentals?.upperLimit ?? null };
  const replayLocked = input.replayEnabled === true || replay.kind !== "live";
  const replayRef = replay.kind === "past" ? replayReference(replay.at, nowSeconds, { previousClose, bounds }, replay.previousClose) : null;
  const view = replay.kind === "live" ? liveView : replay.kind === "past" ? replay.book : null;
  const tickRule = tickRuleOf(symbolKind, view ? [...view.asks, ...view.bids].map((level) => level.price) : []);
  const hours = input.tradingHours ?? DEFAULT_TRADING_HOURS;
  const regularSession = isRegularSession(nowSeconds, hours);
  const krxClosedAt = input.krxClosedAt ?? null;
  const krxClosed = isKrxCloseFilledOnDay(krxClosedAt, nowSeconds, hours);
  const frameKrxClosed = krxClosed && krxClosedAt !== null && liveView !== null && liveView.t !== null && liveView.t >= krxClosedAt;
  const nxtAuctionDepth = replay.kind === "live" && liveView !== null && isNxtAfterAuction(nowSeconds, venue, nxtEnabled, krxClosed, hours);
  const liveQuotes: LadderQuotes | null = liveView
    ? {
        asks: nxtAuctionDepth ? trimSinglePriceLevels(liveView.asks, "ask") : liveView.asks,
        bids: nxtAuctionDepth ? trimSinglePriceLevels(liveView.bids, "bid") : liveView.bids,
        lastPrice: input.awaitingOpening ? null : lastPrice,
        previousClose: input.awaitingOpening ? null : previousClose,
        ...(liveView.extractedRange !== undefined ? { extractedRange: liveView.extractedRange } : {}),
      }
    : null;
  const pastRows: readonly LadderRow[] =
    replay.kind === "past" && replayRef !== null
      ? buildDefaultLadder({
          asks: replay.book.asks,
          bids: replay.book.bids,
          lastPrice: replay.lastPrice,
          previousClose: replayRef.previousClose,
          bounds: replayRef.bounds,
          skipSpreadGap,
          tickRule,
        })
      : [];
  const expectedVi = viForExpected(venue, vi, nxtVi, nowSeconds, liveView?.t ?? null, krxClosed, frameKrxClosed, hours);
  const activeVi = expectedVi?.active === true ? expectedVi : null;
  const expected = replay.kind === "live" && liveView !== null ? visibleExpected(liveView.t, nowSeconds, liveView.expected, expectedVi, venue, nxtEnabled, krxClosedAt, hours) : null;
  const totals: StripTotals =
    replay.kind === "live"
      ? regularStrip({ ask: liveView?.totalAsk ?? null, bid: liveView?.totalBid ?? null })
      : replay.kind === "past"
        ? regularStrip({ ask: replay.book.totalAsk, bid: replay.book.totalBid })
        : regularStrip({ ask: null, bid: null });
  const headPrice = replay.kind === "live" ? lastPrice : replay.kind === "past" ? replay.lastPrice : null;
  const headPreviousClose = replay.kind === "live" ? previousClose : replayRef?.previousClose ?? null;

  return {
    liveView,
    view,
    bounds,
    replayRef,
    replayLocked,
    regularSession,
    tickRule,
    liveQuotes,
    pastRows,
    expected,
    activeVi,
    venueVi: expectedVi,
    totals,
    headPrice,
    headPreviousClose,
  };
}
