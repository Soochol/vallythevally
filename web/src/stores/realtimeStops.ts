import { create } from "zustand";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { ScreenFeedEvent } from "../feed/lossGate";
import type { SubEvent } from "../feed/marketSocket";
import { countsAsSeatKey, seatDirectLive, type useKeyPresenceStore } from "./keyPresence";

export type StreamStopCause = "down" | "rejected" | "connection_limit";

export interface StreamStop {
  readonly symbol: SymbolCode;
  readonly cause: StreamStopCause;
}

interface RealtimeStopsState {
  readonly streams: ReadonlyMap<string, StreamStop>;
  readonly limitedQuotes: ReadonlySet<SymbolCode>;
  readonly blockedBooks: ReadonlyMap<string, SymbolCode>;
  readonly confirmed: ConfirmedStops;
  reportStream(sub: string, symbol: SymbolCode, cause: StreamStopCause | null): void;
  reportLimitedQuotes(symbols: readonly SymbolCode[]): void;
  reportBlockedBook(windowId: string, symbol: SymbolCode | null): void;
  confirm(stops: ConfirmedStops): void;
}

export interface ConfirmedStops {
  readonly symbols: readonly SymbolCode[];
  readonly wholeLink: boolean;
  readonly connectionLimited: boolean;
}

export const NO_STOPS: ConfirmedStops = { symbols: [], wholeLink: false, connectionLimited: false };

const sameSymbols = (a: readonly SymbolCode[], b: readonly SymbolCode[]): boolean => a.length === b.length && a.every((code, index) => code === b[index]);

const sameStops = (a: ConfirmedStops, b: ConfirmedStops): boolean =>
  a.wholeLink === b.wholeLink && a.connectionLimited === b.connectionLimited && sameSymbols(a.symbols, b.symbols);

export const useRealtimeStopsStore = create<RealtimeStopsState>()((set) => ({
  streams: new Map(),
  limitedQuotes: new Set(),
  blockedBooks: new Map(),
  confirmed: NO_STOPS,
  reportStream: (sub, symbol, cause) =>
    set((state) => {
      if ((state.streams.get(sub)?.cause ?? null) === cause) return state;
      const streams = new Map(state.streams);
      if (cause === null) streams.delete(sub);
      else streams.set(sub, { symbol, cause });
      return { streams };
    }),
  reportLimitedQuotes: (symbols) =>
    set((state) => (state.limitedQuotes.size === symbols.length && symbols.every((code) => state.limitedQuotes.has(code)) ? state : { limitedQuotes: new Set(symbols) })),
  reportBlockedBook: (windowId, symbol) =>
    set((state) => {
      if ((state.blockedBooks.get(windowId) ?? null) === symbol) return state;
      const blockedBooks = new Map(state.blockedBooks);
      if (symbol === null) blockedBooks.delete(windowId);
      else blockedBooks.set(windowId, symbol);
      return { blockedBooks };
    }),
  confirm: (confirmed) => set((state) => (sameStops(state.confirmed, confirmed) ? state : { confirmed })),
}));

export function stopCauseAfter(event: ScreenFeedEvent | SubEvent, current: StreamStopCause | null): StreamStopCause | null {
  switch (event.type) {
    case "feed_link":
      if (event.link !== "lost") return null;
      return event.reason === "connection_limit" ? "connection_limit" : "down";
    case "sub_error":
      if (event.code === "realtime_limit") return "rejected";
      return event.code === "kiwoom_unavailable" ? "down" : null;
    case "feed_after_hours":
      return current;
    default:
      return null;
  }
}

type DirectPresence = ReturnType<typeof useKeyPresenceStore.getState>;

export const expectsDirectFeed = (presence: Pick<DirectPresence, "vault" | "engine" | "keys">): boolean =>
  presence.keys.some(countsAsSeatKey) || (presence.engine === "unavailable" && presence.vault.type === "keys" && presence.vault.count > 0);

export const WHOLE_LINK = "*";

export interface StopSources {
  readonly streams: ReadonlyMap<string, StreamStop>;
  readonly limitedQuotes: ReadonlySet<SymbolCode>;
  readonly presence: DirectPresence;
  readonly publicMode: boolean;
  readonly linkDown: boolean;
}

export function stoppedNow({ streams, limitedQuotes, presence, publicMode, linkDown }: StopSources): ReadonlyMap<string, StreamStopCause> {
  const stopped = new Map<string, StreamStopCause>();
  if (linkDown) stopped.set(WHOLE_LINK, "down");
  const rejectionStops = publicMode && expectsDirectFeed(presence);
  const isStoppedByRejection = (symbol: SymbolCode): boolean => rejectionStops && !presence.overflow.has(symbol) && !seatDirectLive(presence, symbol);
  for (const { symbol, cause } of streams.values()) {
    if (cause !== "rejected") stopped.set(symbol, cause);
    else if (!stopped.has(symbol) && isStoppedByRejection(symbol)) stopped.set(symbol, cause);
  }
  for (const symbol of limitedQuotes) if (!stopped.has(symbol) && isStoppedByRejection(symbol)) stopped.set(symbol, "rejected");
  return stopped;
}

export const STOP_GRACE_MS = 15_000;

export interface HeldStop {
  readonly cause: StreamStopCause;
  readonly sinceMs: number;
}

export function holdStops(held: ReadonlyMap<string, HeldStop>, stopped: ReadonlyMap<string, StreamStopCause>, nowMs: number): ReadonlyMap<string, HeldStop> {
  return new Map([...stopped].map(([key, cause]) => [key, { cause, sinceMs: held.get(key)?.sinceMs ?? nowMs }]));
}

export function confirmedStops(held: ReadonlyMap<string, HeldStop>, nowMs: number): ConfirmedStops {
  const due = [...held].filter(([, stop]) => nowMs - stop.sinceMs >= STOP_GRACE_MS);
  if (due.length === 0) return NO_STOPS;
  return {
    symbols: due.flatMap(([key]) => (key === WHOLE_LINK ? [] : [key])).sort(),
    wholeLink: due.some(([key]) => key === WHOLE_LINK),
    connectionLimited: due.some(([, stop]) => stop.cause === "connection_limit"),
  };
}

export function nextConfirmAt(held: ReadonlyMap<string, HeldStop>, nowMs: number): number | null {
  const waiting = [...held.values()].map((stop) => stop.sinceMs + STOP_GRACE_MS).filter((at) => at > nowMs);
  return waiting.length === 0 ? null : Math.min(...waiting);
}

export const hasStops = (stops: ConfirmedStops): boolean => stops.wholeLink || stops.symbols.length > 0;
