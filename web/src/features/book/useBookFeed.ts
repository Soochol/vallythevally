import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getJson } from "../../api/http";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { daySummaryQuery } from "../../api/userData";
import { useFrameFold } from "../../lib/useFrameFold";
import { marketSocket } from "../../stores/realtime";
import type { DayPrices } from "../market-window/PriceLadder";
import type { LastTrade } from "../../feed/tradeTape";
import { acceptAfterHoursLive, acceptAfterHoursSnapshot, acceptLive, acceptSnapshot, EMPTY_BOOK, keepClosingDepth, resumeAfterHours, resumeBook, type AfterHoursState, type BookState, type BookView } from "./bookModel";
import { flushClosingDepth, readClosingDepth, recordClosingDepth } from "./closingDepthCache";

export interface BookFeed {
  readonly book: BookState;
  readonly closingDepth: BookView | null;
  readonly afterHours: AfterHoursState | null;
  readonly lastPrice: number | null;
  readonly lastPriceAt: UnixSeconds | null;
  readonly previousClose: number | null;
  readonly dayPrices: DayPrices;
  readonly connected: boolean;
  readonly downReason: FeedCloseReason | null;
  readonly rejected: SubErrorCode | null;
  readonly snapshotFailed: boolean;
  readonly retry: () => void;
}

interface Live {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly epoch: number;
  readonly book: BookState;
  readonly closingDepth: BookView | null;
  readonly afterHours: AfterHoursState | null;
  readonly linkLive: boolean;
  readonly downReason: FeedCloseReason | null;
  readonly socketOpen: boolean;
  readonly rejected: SubErrorCode | null;
}

const fresh = (code: SymbolCode, venue: Venue, epoch: number, socketOpen: boolean): Live => ({ code, venue, epoch, book: EMPTY_BOOK, closingDepth: readClosingDepth(code, venue, serverSecondsNow()), afterHours: null, linkLive: true, downReason: null, socketOpen, rejected: null });

const heard = (state: Live): Live => (state.linkLive && state.downReason === null ? state : { ...state, linkLive: true, downReason: null });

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
    downReason: null,
    rejected: null,
  };
}

export interface BookFeedOptions {
  readonly summary?: boolean;
}

export function useBookFeed(
  code: SymbolCode,
  venue: Venue,
  lastTrade: LastTrade | null,
  enabled = true,
  options?: BookFeedOptions,
): BookFeed {
  const [resumeState, setResumeState] = useState({ enabled, epoch: 0 });
  let resumeEpoch = resumeState.epoch;
  if (resumeState.enabled !== enabled) {
    resumeEpoch = enabled ? resumeState.epoch + 1 : resumeState.epoch;
    setResumeState({ enabled, epoch: resumeEpoch });
  }
  const [live, fold, commit] = useFrameFold<Live>(() => fresh(code, venue, resumeEpoch, true));

  useEffect(() => {
    commit((state) => (sameTarget(state, code, venue) ? state : fresh(code, venue, resumeEpoch, state.socketOpen)));
  }, [code, venue, resumeEpoch, commit]);

  useEffect(() => {
    if (!enabled) return;
    commit((state) => alignSession(state, code, venue, resumeEpoch));
    const update = (change: (state: Live) => Live) => fold((state) => change(alignSession(state, code, venue, resumeEpoch)));
    const stopWatch = marketSocket.watch((connection) => update((state) => (state.socketOpen === (connection.socket === "open") ? state : { ...state, socketOpen: connection.socket === "open" })));
    const stopBook = marketSocket.subscribeFeed({ symbol: code, kind: "book", venue }, (m) => {
      if (m.type === "feed_book") update((state) => {
        const linked = heard(state);
        const book = acceptLive(linked.book, m.book);
        return book === linked.book ? linked : { ...linked, book, closingDepth: keepClosingDepth(linked.closingDepth, book) };
      });
      else if (m.type === "feed_after_hours") update((state) => ({ ...heard(state), afterHours: acceptAfterHoursLive(m.totals) }));
      else if (m.type === "feed_subscribed") update((state) => (state.linkLive && state.downReason === null && state.rejected === null ? state : { ...state, linkLive: true, downReason: null, rejected: null }));
      else if (m.type === "feed_link") update((state) => {
        const linkLive = m.link !== "lost";
        const downReason = linkLive ? null : (m.reason ?? null);
        return state.linkLive === linkLive && state.downReason === downReason ? state : { ...state, linkLive, downReason };
      });
      else if (m.type === "sub_error") update((state) => (state.rejected === m.code && state.linkLive && state.downReason === null ? state : { ...state, linkLive: true, downReason: null, rejected: m.code }));
      else if (m.type === "resync") update((state) => (state.downReason === null && state.rejected === null ? state : { ...state, downReason: null, rejected: null }));
    });
    return () => {
      stopWatch();
      stopBook();
    };
  }, [code, venue, enabled, resumeEpoch, fold, commit]);

  const snapshot = useQuery({
    queryKey: ["order-book", code, venue, resumeEpoch],
    queryFn: ({ signal }) => getJson<OrderBook>(`/api/symbols/${encodeURIComponent(code)}/order-book?venue=${venue}`, signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (!enabled) return;
    if (snapshot.isError && snapshot.errorUpdatedAt >= snapshot.dataUpdatedAt) {
      commit((state) => {
        const base = alignSession(state, code, venue, resumeEpoch);
        if (base.book.phase === "live") return base;
        const afterHours = base.afterHours?.source === "live" ? base.afterHours : null;
        return base.book.phase === "empty" && base.afterHours === afterHours ? base : { ...base, book: EMPTY_BOOK, afterHours };
      });
      return;
    }
    const data = snapshot.data;
    if (data === undefined || snapshot.dataUpdatedAt === 0) return;
    const fetchedAt = Math.floor(snapshot.dataUpdatedAt / 1000);
    const serverReceivedAt = serverSecondsNow();
    commit((state) => {
      const base = alignSession(state, code, venue, resumeEpoch);
      const book = acceptSnapshot(base.book, data, fetchedAt, serverReceivedAt);
      const afterHours = acceptAfterHoursSnapshot(base.afterHours, data, fetchedAt);
      return book === base.book && afterHours === base.afterHours ? base : { ...base, book, closingDepth: keepClosingDepth(base.closingDepth, book), afterHours };
    });
  }, [code, venue, enabled, resumeEpoch, snapshot.data, snapshot.dataUpdatedAt, snapshot.isError, snapshot.errorUpdatedAt, commit]);

  const summary = useQuery({ ...daySummaryQuery(code, venue), enabled: enabled && options?.summary !== false });
  const open = summary.data?.open ?? null;
  const high = summary.data?.high ?? null;
  const low = summary.data?.low ?? null;
  const dayPrices = useMemo<DayPrices>(() => ({ open, high, low }), [open, high, low]);

  const matched = sameTarget(live, code, venue);
  const book = matched ? live.book : EMPTY_BOOK;
  const closingDepth = matched ? live.closingDepth : null;
  useEffect(() => {
    if (closingDepth !== null) recordClosingDepth(code, venue, closingDepth);
  }, [code, venue, closingDepth]);
  useEffect(() => () => flushClosingDepth(code, venue), [code, venue]);
  const afterHours = matched ? live.afterHours : null;
  const linkLive = !matched || live.linkLive;
  const connected = live.socketOpen && linkLive;
  const downReason = linkLive ? null : live.downReason;
  const rejected = matched ? live.rejected : null;
  const retry = useCallback(() => { void snapshot.refetch(); }, [snapshot.refetch]);
  const quoted = summary.data?.price != null && summary.data.t != null ? { price: summary.data.price, t: summary.data.t } : null;
  const latest = laterPrice(lastTrade, quoted);
  return {
    book,
    closingDepth,
    afterHours,
    lastPrice: latest?.price ?? null,
    lastPriceAt: latest?.t ?? null,
    previousClose: summary.data?.previousClose ?? null,
    dayPrices,
    connected,
    downReason,
    rejected,
    snapshotFailed: snapshot.isError && book.phase === "empty",
    retry,
  };
}

function laterPrice(
  trade: LastTrade | null,
  quote: { readonly price: number; readonly t: number } | null,
): { readonly price: number; readonly t: UnixSeconds } | null {
  if (trade && quote) return trade.t >= quote.t ? trade : quote;
  return trade ?? quote ?? null;
}
