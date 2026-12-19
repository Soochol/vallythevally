import { useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { type CallAuctionViewState, useCallAuctionSession } from "../../stores/callAuctionSession";
import { type PricePublisher, usePricePublisher, type PricePick } from "../../stores/pricePick";
import { useTradeHighlightThreshold } from "../../stores/ui";
import { useViSession, type ViViewState } from "../../stores/viSession";
import { useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { replaySpeedOf, useWindowReplay } from "../tick-replay/scope";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import type { CurrentAccount } from "../order/orderAccount";
import { useFillAccount } from "../replay-fills/useFillAccount";
import { useLadderFills, useLadderFillsWithSummary, useReplayMoment } from "../replay-fills/useLadderFills";
import { type ReplayGhostGate, replayGhostGateOf } from "../replay-fills/useLadderOrders";
import type { LadderFills, LadderFillSummary } from "../replay-fills/rowFills";
import type { FillAccount, ReplayMoment } from "../replay-fills/useReplayFills";
import { buildLadderRows, defaultLadderPrices, type LadderPrices, type LadderRow, ROWS_ABOVE_BASE } from "./ladder";
import type { LadderBounds, ResolvedLadderMarket } from "./ladderMarket";
import { infoSlot, replayInfoSlot, replayTradeSlot, tradeSlot } from "./LadderSlots";
import type { DayPrices, LadderRowSlots } from "./PriceLadder";
import { placeInfoItems, replayInfoItems } from "./quoteInfo";
import { type ReplayHeadTimeView, replayHeadTimeOf, type ReplayNone } from "./ReplayHead";
import type { InfoPager, LadderMarket } from "./useLadderMarket";

const EMPTY_ROWS: readonly LadderRow[] = [];

export interface ExpectedSessions {
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly active: boolean;
}

export interface ExpectedSessionsInput {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly market: Pick<ResolvedLadderMarket, "liveView" | "venueVi" | "expected">;
  readonly tracking: boolean;
}

export function useExpectedSessions({ code, venue, nxtEnabled, market, tracking }: ExpectedSessionsInput): ExpectedSessions {
  const shown = market.liveView !== null;
  const frameAt = market.liveView?.t ?? null;
  const viState = useViSession(code, market.venueVi, market.expected, tracking, shown, frameAt);
  const auctionState = useCallAuctionSession(code, venue, nxtEnabled, market.expected, tracking && shown && viState.kind === "inactive", frameAt);
  return useMemo(() => ({ viState, auctionState, active: viState.kind === "active" || auctionState.kind === "active" }), [viState, auctionState]);
}

export interface LadderRowsView {
  readonly rows: readonly LadderRow[];
  readonly firstBidIndex: number;
  readonly previousClose: number | null;
  readonly dayPrices: DayPrices;
  readonly limits: LadderBounds;
  readonly expectedPrice: number | null;
  readonly rowSlots: LadderRowSlots;
  readonly onPriceClick: PricePublisher | undefined;
}

export type LadderBody =
  | { readonly kind: "replayNone"; readonly replay: ReplayNone }
  | { readonly kind: "waiting"; readonly failed: boolean; readonly retry: () => void }
  | { readonly kind: "past"; readonly ladder: LadderRowsView }
  | { readonly kind: "live"; readonly ladder: LadderRowsView };

export interface LadderView {
  readonly body: LadderBody;
  readonly rows: readonly LadderRow[];
  readonly expected: ExpectedSessions;
  readonly headTime: ReplayHeadTimeView | null;
}

export interface LadderViewOptions {
  readonly code: SymbolCode;
  readonly windowId: WindowId;
  readonly pager: InfoPager;
  readonly pickSource: PricePick["sourceKind"];
  readonly holdRows?: boolean;
}

function useHeldWhile<T>(value: T, hold: boolean, same: (a: T, b: T) => boolean): T {
  const [held, setHeld] = useState(value);
  if (!hold && !same(held, value)) setHeld(value);
  return hold ? held : value;
}

const sameLadderPrices = (a: LadderPrices | null, b: LadderPrices | null): boolean =>
  a === b || (a !== null && b !== null && a.sidesSplit === b.sidesSplit && a.prices.length === b.prices.length && a.prices.every((price, row) => price === b.prices[row]));

export function useLadderView(market: LadderMarket, { code, windowId, pager, pickSource, holdRows = false }: LadderViewOptions): LadderView {
  const { replay, feed, trades, bounds, tickRule, skipSpreadGap, headPreviousClose } = market;
  const liveQuotes = replay.kind === "live" ? market.liveQuotes : null;
  const highlightThreshold = useTradeHighlightThreshold();
  const expected = useExpectedSessions({ code, venue: market.venue, nxtEnabled: market.symbolInfo?.nxtEnabled === true, market, tracking: replay.kind === "live" });
  const publisher = usePricePublisher(windowId, code, pickSource);
  const onPriceClick = replay.kind === "live" && !market.replayLocked && publisher !== null ? publisher : undefined;

  const freshPrices = useMemo(
    () => (liveQuotes === null ? null : defaultLadderPrices({ ...liveQuotes, bounds, tickRule, skipSpreadGap })),
    [liveQuotes, bounds, tickRule, skipSpreadGap],
  );
  const prices = useHeldWhile(freshPrices, holdRows, sameLadderPrices);
  const liveRows = useMemo(
    () => (liveQuotes === null || prices === null ? EMPTY_ROWS : buildLadderRows(prices.prices, liveQuotes, prices.sidesSplit)),
    [liveQuotes, prices],
  );
  const pastRows = market.pastRows;
  const pastLimits = market.replayRef?.bounds ?? bounds;

  const body = useMemo<LadderBody>(() => {
    if (replay.kind === "none") return { kind: "replayNone", replay };
    if (replay.kind === "past") {
      const lines = placeInfoItems(pastRows, replayInfoItems({ previousClose: headPreviousClose, dayPrices: replay.dayPrices }, pager.flipped));
      return {
        kind: "past",
        ladder: {
          rows: pastRows,
          firstBidIndex: ROWS_ABOVE_BASE,
          previousClose: headPreviousClose,
          dayPrices: replay.dayPrices,
          limits: pastLimits,
          expectedPrice: null,
          rowSlots: { infoCard: replayInfoSlot(lines, pager), infoLineCount: lines.length, bottomLeft: replayTradeSlot(replay.trades, headPreviousClose, highlightThreshold) },
          onPriceClick: undefined,
        },
      };
    }
    if (liveQuotes === null) return { kind: "waiting", failed: feed.snapshotFailed, retry: feed.retry };
    return {
      kind: "live",
      ladder: {
        rows: liveRows,
        firstBidIndex: ROWS_ABOVE_BASE,
        previousClose: feed.previousClose,
        dayPrices: feed.dayPrices,
        limits: bounds,
        expectedPrice: market.expected?.price ?? null,
        rowSlots: { infoCard: infoSlot(placeInfoItems(liveRows, market.info), pager), bottomLeft: tradeSlot(trades, feed.previousClose, highlightThreshold) },
        onPriceClick,
      },
    };
  }, [replay, pastRows, liveRows, headPreviousClose, pastLimits, bounds, pager, highlightThreshold, liveQuotes, feed.snapshotFailed, feed.retry, feed.previousClose, feed.dayPrices, market.expected, market.info, trades, onPriceClick]);

  const rows = body.kind === "past" || body.kind === "live" ? body.ladder.rows : EMPTY_ROWS;
  return { body, rows, expected, headTime: replayHeadTimeOf(replay) };
}

export interface LadderReplayFills {
  readonly moment: ReplayMoment | null;
  readonly account: FillAccount | null;
  readonly speed: number;
  readonly ghostGate: ReplayGhostGate;
  readonly fills: LadderFills | null;
  readonly summary: LadderFillSummary | null;
}

export function useLadderReplayFills(market: LadderMarket, code: SymbolCode, windowId: WindowId, orderAccount: CurrentAccount | null): LadderReplayFills {
  const windowReplay = useWindowReplay(windowId, code);
  const cursorMoment = useReplayMoment(useWorkspaceReplayCursor(code, windowId));
  const moment = market.replay.kind === "live" ? null : cursorMoment;
  const speed = replaySpeedOf(windowReplay);
  const ghostGate = useMemo(() => replayGhostGateOf(windowReplay), [windowReplay]);
  const account = useFillAccount(orderAccount);
  const { fills, summary } = useLadderFillsWithSummary(code, market.replay.kind === "past" ? moment : null, moment, account, market.tickRule, speed);
  return { moment, account, speed, ghostGate, fills, summary };
}

export function useObservedLadderFills(market: LadderMarket, code: SymbolCode, windowId: WindowId): LadderFills | null {
  const windowReplay = useWindowReplay(windowId, code);
  const cursorMoment = useReplayMoment(useWorkspaceReplayCursor(code, windowId));
  const moment = market.replay.kind === "past" ? cursorMoment : null;
  const speed = replaySpeedOf(windowReplay);
  const account = useFillAccount(useOrderWindowAccount().current);
  return useLadderFills(code, moment, account, market.tickRule, speed);
}
