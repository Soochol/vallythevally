import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getJson } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import { useServerCalendarStore } from "../../api/serverMode";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { tradingHoursForTime } from "../../lib/marketSession";
import { useFrameFold } from "../../lib/useFrameFold";
import { useDaySummary, withoutQueryTime } from "../../stores/daySummary";
import { marketSocket } from "../../stores/realtime";
import type { DayPrices } from "../market-window/PriceLadder";
import type { LastTrade } from "../../feed/tradeTape";
import { acceptAfterHoursLive, acceptAfterHoursSnapshot, acceptLive, acceptSnapshot, EMPTY_BOOK, keepClosingDepths, type KeptDepths, resumeAfterHours, resumeBook, type AfterHoursState, type BookState } from "./bookModel";
import { flushClosingDepth, readClosingDepth, recordClosingDepth } from "./closingDepthCache";
import { reachedDayPrices } from "./reachedDayPrices";
import { tradingCalendarNow } from "../../stores/tradingCalendar";

export interface BookFeed {
  readonly book: BookState;
  readonly closingDepth: KeptDepths;
  readonly afterHours: AfterHoursState | null;
  readonly lastPrice: number | null;
  readonly lastPriceAt: UnixSeconds | null;
  readonly previousClose: number | null;
  readonly dayPrices: DayPrices;
  readonly connected: boolean;
  readonly rejected: SubErrorCode | null;
  readonly receiving: boolean;
  readonly snapshotFailed: boolean;
  readonly retry: () => void;
}

interface Live {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly epoch: number;
  readonly book: BookState;
  readonly closingDepth: KeptDepths;
  readonly afterHours: AfterHoursState | null;
  readonly linkLive: boolean;
  readonly socketOpen: boolean;
  readonly rejected: SubErrorCode | null;
}

const NO_KEPT_DEPTHS: KeptDepths = { regular: null, nxt: null };

const fresh = (code: SymbolCode, venue: Venue, epoch: number, socketOpen: boolean): Live => ({ code, venue, epoch, book: EMPTY_BOOK, closingDepth: { regular: readClosingDepth(code, venue, serverSecondsNow()), nxt: null }, afterHours: null, linkLive: true, socketOpen, rejected: null });

const heard = (state: Live): Live => (state.linkLive ? state : { ...state, linkLive: true });

const sameTarget = (state: Live, code: SymbolCode, venue: Venue) => state.code === code && state.venue === venue;

function alignSession(state: Live, code: SymbolCode, venue: Venue, epoch: number): Live {
  if (!sameTarget(state, code, venue)) return fresh(code, venue, epoch, state.socketOpen);
  if (state.epoch === epoch) return state;
  return {
    ...state,
    epoch,
    book: resumeBook(state.book),
    afterHours: resumeAfterHours(state.afterHours),
    linkLive: true,
    rejected: null,
  };
}

export const BOOK_POLL_MS = 1_000;
export const BOOK_SILENCE_LIMIT_MS = 3_000;

const isCut = (state: Live): boolean => !state.socketOpen || !state.linkLive || state.rejected === "realtime_limit" || state.rejected === "kiwoom_unavailable";

function useBookReceiving(polling: boolean, polledAt: number): boolean {
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    setSilent(false);
    if (!polling) return;
    const timer = setTimeout(() => setSilent(true), BOOK_SILENCE_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [polling, polledAt]);
  return !polling || !silent;
}

export interface BookFeedOptions {
  readonly summary?: boolean;
  readonly pollWhileCut?: boolean;
  readonly nxtEnabled?: boolean;
}

export function useBookFeed(
  code: SymbolCode,
  venue: Venue,
  lastTrade: LastTrade | null,
  enabled = true,
  options?: BookFeedOptions,
): BookFeed {
  const symbolInfo = useSymbolInfo(enabled && venue !== "combined" && options?.nxtEnabled === undefined ? code : null).data;
  const venueBookNxt = venue !== "combined" && (options?.nxtEnabled ?? symbolInfo?.nxtEnabled === true);
  const [resumeState, setResumeState] = useState({ enabled, epoch: 0 });
  let resumeEpoch = resumeState.epoch;
  if (resumeState.enabled !== enabled) {
    resumeEpoch = enabled ? resumeState.epoch + 1 : resumeState.epoch;
    setResumeState({ enabled, epoch: resumeEpoch });
  }
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const [live, fold, commit] = useFrameFold<Live>(() => fresh(code, venue, resumeEpoch, true));

  useEffect(() => {
    commit((state) => (sameTarget(state, code, venue) ? state : fresh(code, venue, resumeEpoch, state.socketOpen)));
  }, [code, venue, resumeEpoch, commit]);

  useEffect(() => {
    commit((state) => {
      if (!sameTarget(state, code, venue) || state.closingDepth.regular !== null) return state;
      const regular = readClosingDepth(code, venue, serverSecondsNow());
      return regular === null ? state : { ...state, closingDepth: { ...state.closingDepth, regular } };
    });
  }, [code, venue, tradingHours, commit]);

  useEffect(() => {
    if (!enabled) return;
    commit((state) => alignSession(state, code, venue, resumeEpoch));
    const update = (change: (state: Live) => Live) => fold((state) => change(alignSession(state, code, venue, resumeEpoch)));
    const stopWatch = marketSocket.watch((connection) => update((state) => (state.socketOpen === (connection.socket === "open") ? state : { ...state, socketOpen: connection.socket === "open" })));
    const stopBook = marketSocket.subscribeFeed({ symbol: code, kind: "book", venue, ...(venueBookNxt ? { nxtEnabled: true } : {}) }, (m) => {
      if (m.type === "feed_book") update((state) => {
        const linked = heard(state);
        const book = acceptLive(linked.book, m.book);
        const hours = tradingHoursForTime(m.book.t, useServerCalendarStore.getState().tradingHours);
        return book === linked.book ? linked : { ...linked, book, closingDepth: keepClosingDepths(linked.closingDepth, book, hours) };
      });
      else if (m.type === "feed_after_hours") update((state) => ({ ...state, afterHours: acceptAfterHoursLive(m.totals) }));
      else if (m.type === "feed_subscribed") update((state) => (state.linkLive && state.rejected === null ? state : { ...state, linkLive: true, rejected: null }));
      else if (m.type === "feed_link") update((state) => {
        const linkLive = m.link !== "lost";
        return state.linkLive === linkLive ? state : { ...state, linkLive };
      });
      else if (m.type === "sub_error") update((state) => (state.rejected === m.code && state.linkLive ? state : { ...state, linkLive: true, rejected: m.code }));
      else if (m.type === "resync") update((state) => (state.rejected === null ? state : { ...state, rejected: null }));
    });
    return () => {
      stopWatch();
      stopBook();
    };
  }, [code, venue, enabled, venueBookNxt, resumeEpoch, fold, commit]);

  const polling = enabled && options?.pollWhileCut === true && sameTarget(live, code, venue) && isCut(live);
  const snapshot = useQuery({
    queryKey: ["order-book", code, venue, resumeEpoch],
    queryFn: ({ signal }) => getJson<OrderBook>(`/api/symbols/${encodeURIComponent(code)}/order-book?venue=${venue}`, signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: polling ? BOOK_POLL_MS : false,
  });
  const receiving = useBookReceiving(polling, snapshot.dataUpdatedAt);

  useEffect(() => {
    if (!enabled) return;
    if (snapshot.isError && snapshot.errorUpdatedAt >= snapshot.dataUpdatedAt) {
      commit((state) => {
        const base = alignSession(state, code, venue, resumeEpoch);
        if (base.book.phase === "live" || isCut(base)) return base;
        const afterHours = base.afterHours?.source === "live" ? base.afterHours : null;
        return base.book.phase === "empty" && base.afterHours === afterHours ? base : { ...base, book: EMPTY_BOOK, afterHours };
      });
      return;
    }
    const data = snapshot.data;
    if (data === undefined || snapshot.dataUpdatedAt === 0) return;
    const fetchedAt = Math.floor(snapshot.dataUpdatedAt / 1000);
    const serverReceivedAt = serverSecondsNow();
    const calendar = tradingCalendarNow();
    const hours = tradingHoursForTime(serverReceivedAt, tradingHours);
    commit((state) => {
      const base = alignSession(state, code, venue, resumeEpoch);
      const book = acceptSnapshot(isCut(base) ? resumeBook(base.book) : base.book, data, fetchedAt, serverReceivedAt, calendar);
      const afterHours = acceptAfterHoursSnapshot(base.afterHours, data, fetchedAt);
      return book === base.book && afterHours === base.afterHours ? base : { ...base, book, closingDepth: keepClosingDepths(base.closingDepth, book, hours), afterHours };
    });
  }, [code, venue, enabled, resumeEpoch, snapshot.data, snapshot.dataUpdatedAt, snapshot.isError, snapshot.errorUpdatedAt, tradingHours, commit]);

  const summary = useDaySummary(code, venue, enabled && options?.summary !== false);
  const { open, high, low } = reachedDayPrices({ open: summary?.open ?? null, high: summary?.high ?? null, low: summary?.low ?? null }, summary?.t ?? null, lastTrade);
  const dayPrices = useMemo<DayPrices>(() => ({ open, high, low }), [open, high, low]);

  const matched = sameTarget(live, code, venue);
  const book = matched ? live.book : EMPTY_BOOK;
  const closingDepth = matched ? live.closingDepth : NO_KEPT_DEPTHS;
  const regularDepth = closingDepth.regular;
  useEffect(() => {
    if (regularDepth !== null) recordClosingDepth(code, venue, regularDepth, tradingHours);
  }, [code, venue, regularDepth, tradingHours]);
  useEffect(() => () => flushClosingDepth(code, venue), [code, venue]);
  const afterHours = matched ? live.afterHours : null;
  const linkLive = !matched || live.linkLive;
  const connected = live.socketOpen && linkLive;
  const rejected = matched ? live.rejected : null;
  const retry = useCallback(() => { void snapshot.refetch(); }, [snapshot.refetch]);
  const quoted = summary?.price != null && summary.t != null ? { price: summary.price, t: summary.t, tradedAt: withoutQueryTime(summary).t ?? summary.t } : null;
  const latest = laterPrice(lastTrade, quoted);
  return {
    book,
    closingDepth,
    afterHours,
    lastPrice: latest?.price ?? null,
    lastPriceAt: latest?.t ?? null,
    previousClose: summary?.previousClose ?? null,
    dayPrices,
    connected,
    rejected,
    receiving,
    snapshotFailed: snapshot.isError && book.phase === "empty",
    retry,
  };
}

function laterPrice(
  trade: LastTrade | null,
  quote: { readonly price: number; readonly t: UnixSeconds; readonly tradedAt: UnixSeconds } | null,
): { readonly price: number; readonly t: UnixSeconds } | null {
  if (trade && quote) return trade.t >= quote.tradedAt ? trade : quote;
  return trade ?? quote ?? null;
}
