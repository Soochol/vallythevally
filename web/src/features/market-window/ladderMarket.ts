import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { type BookState, type BookView, regularStrip, type StripTotals } from "../book/bookModel";
import { callAuctionAt, notBeforeKrxClose } from "../../lib/callAuction";
import { isRegularSession } from "../book/sessionWindows";
import { type ReplayReference, replayReference, type ReplayView } from "../book-replay/replay";
import { buildDefaultLadder, type LadderQuotes, type LadderRow, trimSinglePriceLevels } from "./ladder";
import { type MarketMoment, singlePriceTradingOf } from "./marketMoment";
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
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly replay: ReplayView;
  readonly replayEnabled: boolean;
  readonly moment: MarketMoment;
  readonly skipSpreadGap: boolean;
  readonly awaitingOpening: boolean;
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

export function resolveLadderMarket(input: LadderMarketInput): ResolvedLadderMarket {
  const { book, lastPrice, previousClose, fundamentals, symbolKind, venue, nxtEnabled, replay, moment, skipSpreadGap } = input;
  const { nowSeconds, calendar, krxClosedAt } = moment;
  const liveView = book.phase === "empty" ? null : book.view;
  const bounds: LadderBounds = { lower: fundamentals?.lowerLimit ?? null, upper: fundamentals?.upperLimit ?? null };
  const replayLocked = input.replayEnabled || replay.kind !== "live";
  const replayRef = replay.kind === "past" ? replayReference(replay.at, nowSeconds, { previousClose, bounds }, replay.previousClose) : null;
  const view = replay.kind === "live" ? liveView : replay.kind === "past" ? replay.book : null;
  const tickRule = tickRuleOf(symbolKind, view ? [...view.asks, ...view.bids].map((level) => level.price) : []);
  const regularSession = isRegularSession(nowSeconds, calendar);
  const { auctionMarket, venueVi, expected: liveExpected } = singlePriceTradingOf(liveView, venue, nxtEnabled, moment);
  const nxtAuctionDepth = replay.kind === "live" && liveView !== null && callAuctionAt(notBeforeKrxClose(nowSeconds, krxClosedAt), auctionMarket)?.kind === "nxt_after";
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
  const activeVi = venueVi?.active === true ? venueVi : null;
  const expected = replay.kind === "live" ? liveExpected : null;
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
    venueVi,
    totals,
    headPrice,
    headPreviousClose,
  };
}
