import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Venue } from "../../api/generated/Venue";
import { useFundamentalsWithFreshness, useSymbolInfo } from "../../api/queries";
import { daySummaryQuery } from "../../api/userData";
import type { WindowId } from "../../layout/kinds";
import { isBeforeRegularOpen, isKrxOnly } from "../../lib/krxOpening";
import { isSymbolRegularClosed } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { marketSocket } from "../../stores/realtime";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useSymbolVi } from "../../stores/symbolVi";
import { useClosingBook } from "../book/useClosingDepth";
import { type BookFeed, useBookFeed } from "../book/useBookFeed";
import type { ReplayView } from "../book-replay/replay";
import { useBookReplay, useBookReplayEnabled, useBookReplayOrderLock } from "../book-replay/useBookReplay";
import type { LastTrade, TradeRow } from "../../feed/tradeTape";
import { useTradeTape } from "../trades/useTradeTape";
import { useLiveGate, useWindowVisible } from "../workspace/windowVisibility";
import { useKeylessRelay } from "../relay-limits/useKeylessRelay";
import { useFeedDownSince } from "./feedStatus";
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
}

export function useInfoPager(): InfoPager {
  const [page, setPage] = useState<InfoPage>(0);
  const [flipped, setFlipped] = useState<ReadonlySet<InfoKey>>(() => new Set());
  const toggle = useCallback((key: InfoKey) => {
    setFlipped((previous) => toggleInfoKey(previous, key));
  }, []);
  return { page, select: setPage, flipped, toggle };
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
  readonly downSince: number | null;
  readonly closingNote: string | null;
  readonly feedClosed: boolean;
}

export function useLadderMarket(code: SymbolCode, pager: InfoPager, skipSpreadGap: boolean, windowId?: WindowId): LadderMarket {
  const windowVisible = useWindowVisible();
  const liveClock = useLiveGate();
  const venue = useShownVenue(code);
  const replayEnabled = useBookReplayEnabled(code, windowId);
  const replayOrderLock = useBookReplayOrderLock(code, windowId);
  const replay = useBookReplay(code, windowId);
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

  const feed = useBookFeed(code, venue, trades.lastTrade, liveEnabled);
  const { query: fundamentalsQuery, limitsUsable } = useFundamentalsWithFreshness(code);
  const fundamentals = fundamentalsQuery.data;
  const symbolInfo = useSymbolInfo(code).data;
  const summary = useQuery({ ...daySummaryQuery(code, venue), enabled: windowVisible }).data ?? null;

  const vi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const viActive = vi?.active === true || nxtVi?.active === true;
  const nowSeconds = useMarketSessionSeconds(liveClock, viActive);
  const closedToday = useServerMarketClosed();
  const feedClosed = isSymbolRegularClosed(symbolInfo, nowSeconds, closedToday);
  const nxtEnabled = symbolInfo?.nxtEnabled === true;
  const downSince = useFeedDownSince(feed.connected);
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
        afterHours: relayHidesExtras ? null : feed.afterHours,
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
      }),
    [book, feed.afterHours, relayHidesExtras, feed.lastPrice, feed.previousClose, fundamentals, symbolInfo?.kind, replay, replayOrderLock, vi, nxtVi, venue, nxtEnabled, nowSeconds, skipSpreadGap, awaitingOpening],
  );

  const pricesWithheld = replay.kind === "live" && (awaitingOpening || (isKrxOnly(code, symbolInfo) && isBeforeRegularOpen(nowSeconds, closedToday)));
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
    limitRowBounds: limitsUsable ? resolved.bounds : NO_LIMIT_ROW_BOUNDS,
    downSince,
    closingNote,
    feedClosed,
  };
}
