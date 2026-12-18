import { useCallback, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Venue } from "../../api/generated/Venue";
import { useFundamentalsWithFreshness, useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { isBeforeRegularOpen, isKrxOnly } from "../../lib/krxOpening";
import { describeMarketDay, isSymbolRegularClosed } from "../../lib/marketSession";
import { useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { useDaySummary } from "../../stores/daySummary";
import { kstDayOf } from "../../stores/expectedHistory";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { marketSocket } from "../../stores/realtime";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useSymbolVi } from "../../stores/symbolVi";
import { shownAfterHours } from "../book/afterHoursSlot";
import type { StripTotals } from "../book/bookModel";
import { useAfterHoursTotals } from "../book/useAfterHoursTotals";
import { useClosingBook } from "../book/useClosingDepth";
import { useTradingCalendar } from "../book/useTradingCalendar";
import { type BookFeed, useBookFeed } from "../book/useBookFeed";
import type { ReplayView } from "../book-replay/replay";
import { useBookReplay, useBookReplayEnabled, useBookReplayOrderLock } from "../book-replay/useBookReplay";
import type { LastTrade, TradeRow } from "../../feed/tradeTape";
import { useTradeTape } from "../trades/useTradeTape";
import { useLiveGate, useWindowVisible } from "../workspace/windowVisibility";
import { useKeylessRelay } from "../relay-limits/useKeylessRelay";
import { type FooterView, footerTotals, footerViewOf, type TotalsChoice } from "./footerView";
import { type LadderBounds, type ResolvedLadderMarket, resolveLadderMarket } from "./ladderMarket";
import { type InfoKey, type InfoLine, type InfoPage, quoteInfoItems, toggleInfoKey } from "./quoteInfo";
import { useKrxClose } from "./useKrxClose";
import { tradeRows } from "./recentTrades";
import { useShownVenue } from "./useShownVenue";
import { useViInfo } from "./useViInfo";

const HISTORY_PAGES = 1;
const NO_DAY_PRICES = { open: null, high: null, low: null } as const;
const NO_LIMIT_ROW_BOUNDS: LadderBounds = { lower: null, upper: null };

export interface InfoPager {
  readonly page: InfoPage;
  readonly select: (page: InfoPage) => void;
  readonly flipped: ReadonlySet<InfoKey>;
  readonly toggle: (key: InfoKey) => void;
  readonly totalsChoice: TotalsChoice | null;
  readonly chooseTotals: (choice: TotalsChoice) => void;
}

export function useInfoPager(): InfoPager {
  const [page, setPage] = useState<InfoPage>(0);
  const [flipped, setFlipped] = useState<ReadonlySet<InfoKey>>(() => new Set());
  const [totalsChoice, chooseTotals] = useState<TotalsChoice | null>(null);
  const toggle = useCallback((key: InfoKey) => {
    setFlipped((previous) => toggleInfoKey(previous, key));
  }, []);
  return { page, select: setPage, flipped, toggle, totalsChoice, chooseTotals };
}

export interface LadderFooterModel {
  readonly view: FooterView;
  readonly totals: StripTotals;
  readonly toggle: () => void;
}

export interface LadderTrades {
  readonly strength: number | null;
  readonly sameTimeRatio: number | null;
  readonly lastTrade: LastTrade | null;
  readonly trades: readonly TradeRow[];
  readonly hold: () => void;
  readonly release: () => void;
}

export interface LadderMarket extends ResolvedLadderMarket {
  readonly venue: Venue;
  readonly trades: LadderTrades;
  readonly pricesWithheld: boolean;
  readonly feed: BookFeed;
  readonly replayEnabled: boolean;
  readonly replay: ReplayView;
  readonly symbolInfo: SymbolInfo | undefined;
  readonly info: readonly InfoLine[];
  readonly limitRowBounds: LadderBounds;
  readonly closingNote: string | null;
  readonly feedClosed: boolean;
  readonly footer: LadderFooterModel;
}

export interface LadderMarketOptions {
  readonly pollWhileCut?: boolean;
}

export function useLadderMarket(code: SymbolCode, pager: InfoPager, skipSpreadGap: boolean, windowId?: WindowId, options?: LadderMarketOptions): LadderMarket {
  const windowVisible = useWindowVisible();
  const liveClock = useLiveGate();
  const venue = useShownVenue(code);
  const replayEnabled = useBookReplayEnabled(code, windowId);
  const replayOrderLock = useBookReplayOrderLock(code, windowId);
  const replay = useBookReplay(code, windowId, true);
  const liveEnabled = windowVisible && replay.kind === "live";
  const { state: tapeState, dispatch: tapeDispatch } = useTradeTape(marketSocket, code, venue, HISTORY_PAGES, liveEnabled);
  const shownVenue = tapeState.historyVenue ?? venue;
  const tradeList = useMemo(() => tradeRows(tapeState, shownVenue), [tapeState, shownVenue]);
  const hold = useCallback(() => tapeDispatch({ type: "hold" }), [tapeDispatch]);
  const release = useCallback(() => tapeDispatch({ type: "release" }), [tapeDispatch]);
  const trades = useMemo<LadderTrades>(
    () => ({ strength: tapeState.strength, sameTimeRatio: tapeState.sameTimeRatio, lastTrade: tapeState.lastTrade, trades: tradeList, hold, release }),
    [tapeState.strength, tapeState.sameTimeRatio, tapeState.lastTrade, tradeList, hold, release],
  );

  const symbolInfo = useSymbolInfo(code).data;
  const vi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const viActive = vi?.active === true || nxtVi?.active === true;
  const nowSeconds = useMarketSessionSeconds(liveClock, viActive);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(nowSeconds), liveClock);
  const closedToday = useServerMarketClosed();
  const feedClosed = isSymbolRegularClosed(symbolInfo, nowSeconds, closedToday);
  const tradingNow = describeMarketDay(nowSeconds, closedToday).openNow && !feedClosed;
  const feed = useBookFeed(code, venue, trades.lastTrade, liveEnabled, { pollWhileCut: options?.pollWhileCut === true && liveClock && tradingNow });
  const { query: fundamentalsQuery, limitsUsable } = useFundamentalsWithFreshness(code);
  const fundamentals = fundamentalsQuery.data;
  const summary = useDaySummary(code, venue, windowVisible) ?? null;

  const nxtEnabled = symbolInfo?.nxtEnabled === true;
  const relayHidesExtras = useKeylessRelay();
  const { book, closingNote, awaitingOpening } = useClosingBook({
    code,
    venue,
    feed,
    nxtEnabled: symbolInfo?.nxtEnabled,
    fetchEnabled: liveEnabled,
    showNote: replay.kind === "live",
  });

  const resolved = useMemo(
    () =>
      resolveLadderMarket({
        book,
        lastPrice: feed.lastPrice,
        previousClose: feed.previousClose,
        fundamentals,
        symbolKind: symbolInfo?.kind ?? null,
        replay,
        replayEnabled: replayOrderLock,
        vi,
        nxtVi,
        venue,
        nxtEnabled,
        nowSeconds,
        skipSpreadGap,
        awaitingOpening,
        krxClosedAt,
      }),
    [book, feed.lastPrice, feed.previousClose, fundamentals, symbolInfo?.kind, replay, replayOrderLock, vi, nxtVi, venue, nxtEnabled, nowSeconds, skipSpreadGap, awaitingOpening, krxClosedAt],
  );

  const calendar = useTradingCalendar();
  const current = shownAfterHours(nowSeconds, calendar);
  const shown = useMemo(() => ({ slot: { session: current.slot.session, day: current.slot.day }, live: current.live }), [current.slot.session, current.slot.day, current.live]);
  const nxtEnabledKnown = symbolInfo === undefined ? null : nxtEnabled;
  const replayAt = replay.kind === "live" ? null : replay.at;
  const footerView = useMemo(
    () => footerViewOf({ replayKind: replay.kind, replayAt, venue, nxtEnabled: nxtEnabledKnown, shown, choice: pager.totalsChoice }),
    [replay.kind, replayAt, venue, nxtEnabledKnown, shown, pager.totalsChoice],
  );
  const afterHoursTotals = useAfterHoursTotals({ code, shown, feed: feed.afterHours, asking: footerView.kind === "afterHours" && liveEnabled && !isIndexCode(code) });
  const { chooseTotals } = pager;
  const toggleTotals = useCallback(() => chooseTotals(footerView.kind === "afterHours" ? "clock" : "afterHours"), [chooseTotals, footerView.kind]);
  const footerStrip = useMemo(() => footerTotals(footerView, resolved.totals, afterHoursTotals), [footerView, resolved.totals, afterHoursTotals]);
  const footer = useMemo<LadderFooterModel>(() => ({ view: footerView, totals: footerStrip, toggle: toggleTotals }), [footerView, footerStrip, toggleTotals]);

  const ladderWithheld = replay.kind === "live" && awaitingOpening;
  const pricesWithheld = ladderWithheld || (replay.kind === "live" && isKrxOnly(code, symbolInfo) && isBeforeRegularOpen(nowSeconds, closedToday));
  const viInfo = useViInfo({ code, vi: resolved.venueVi, shown: pager.page === 1, regularSession: resolved.regularSession, now: nowSeconds, tickRule: resolved.tickRule });
  const krxClose = useKrxClose(code, summary?.t ?? null, nowSeconds, windowVisible && replay.kind === "live");
  const info = quoteInfoItems(
    pager.page,
    { price: pricesWithheld ? null : feed.lastPrice ?? summary?.price ?? null, previousClose: feed.previousClose, summary: pricesWithheld && summary !== null ? { ...summary, ...NO_DAY_PRICES } : summary, fundamentals: fundamentals ?? null, sameTimeRatio: trades.sameTimeRatio, vi: viInfo, krxClose },
    pager.flipped,
  );

  return {
    ...resolved,
    expected: relayHidesExtras ? null : resolved.expected,
    venue,
    trades,
    pricesWithheld,
    feed: pricesWithheld ? { ...feed, dayPrices: NO_DAY_PRICES } : feed,
    replayEnabled,
    replay,
    symbolInfo,
    info,
    limitRowBounds: limitsUsable && !ladderWithheld ? resolved.bounds : NO_LIMIT_ROW_BOUNDS,
    closingNote,
    feedClosed,
    footer,
  };
}
