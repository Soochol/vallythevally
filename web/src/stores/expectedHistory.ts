import type { ExpectedHistoryDay } from "../api/generated/ExpectedHistoryDay";
import type { ExpectedPoint } from "../api/generated/ExpectedPoint";
import type { ExpectedSession } from "../api/generated/ExpectedSession";
import type { ExpectedSessionKind } from "../api/generated/ExpectedSessionKind";
import type { ExpectedSessionOutcome } from "../api/generated/ExpectedSessionOutcome";
import type { ExpectedViMeta } from "../api/generated/ExpectedViMeta";
import type { FeedExpected } from "../api/generated/FeedExpected";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import type { ViMarket } from "../api/generated/ViMarket";
import type { ViState } from "../api/generated/ViState";
import { getJson } from "../api/http";
import { withReadRetry } from "../api/retry";
import { useServerCalendarStore } from "../api/serverMode";
import type { FeedEvent, FeedRequest, MarketSocket, ViEvent } from "../feed/marketSocket";
import { isMarketOpen } from "../lib/time";
import { secondOfDay } from "../feed/tradeTape";
import {
  DEFAULT_TRADING_HOURS,
  sessionSchedule,
  type TradingHours,
  type TradingHoursByDate,
  tradingHoursForDay,
  tradingHoursForTime,
} from "../lib/marketSession";
import { isIndexCode } from "../lib/symbol";
import { visitorRealtimeClosed } from "./visitorGate";

export const MAX_CALL_AUCTION_POINTS = 1_800;
export const MAX_VI_POINTS = 300;
export const MAX_EXPECTED_POINTS = MAX_VI_POINTS;
export const MAX_EXPECTED_SESSIONS = 500;
export const EMPTY_EXPECTED_POINTS: readonly ExpectedPoint[] = [];

export const KST_OFFSET_SECS = 9 * 3600;
export const DAY_SECS = 86_400;

export const clockSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

export type CallAuctionKind = "opening" | "closing" | "nxt_after";

export interface CallAuctionWindow {
  readonly kind: CallAuctionKind;
  readonly market: ViMarket;
  readonly tinyLabel: string;
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly startSecond: number;
  readonly endSecond: number;
}

interface CallAuctionWindowSpec extends CallAuctionWindow {
  readonly combinedStartSecond: number;
}

function buildAuctionWindows(hours: TradingHours): readonly CallAuctionWindowSpec[] {
  const schedule = sessionSchedule(hours);
  return [
    {
      kind: "opening",
      market: "krx",
      tinyLabel: "장전",
      shortLabel: "장전동시",
      fullLabel: "장전 동시호가 · KRX",
      startSecond: schedule.openingAuctionStart,
      combinedStartSecond: schedule.combinedOpeningAuctionStart,
      endSecond: schedule.regularOpen,
    },
    {
      kind: "closing",
      market: "krx",
      tinyLabel: "장후",
      shortLabel: "장후동시",
      fullLabel: "장후 동시호가 · KRX",
      startSecond: schedule.closingAuctionStart,
      combinedStartSecond: schedule.closingAuctionStart,
      endSecond: schedule.regularClose,
    },
    {
      kind: "nxt_after",
      market: "nxt",
      tinyLabel: "애프터",
      shortLabel: "애프터동시",
      fullLabel: "애프터 동시호가 · NXT",
      startSecond: schedule.regularClose,
      combinedStartSecond: schedule.regularClose,
      endSecond: schedule.nxtAfterAuctionEnd,
    },
  ];
}

const DEFAULT_AUCTION_WINDOWS: readonly CallAuctionWindowSpec[] = buildAuctionWindows(DEFAULT_TRADING_HOURS);

function auctionWindowsFor(hours: TradingHours = DEFAULT_TRADING_HOURS): readonly CallAuctionWindowSpec[] {
  if (
    hours.openMinute === DEFAULT_TRADING_HOURS.openMinute &&
    hours.closeMinute === DEFAULT_TRADING_HOURS.closeMinute
  ) {
    return DEFAULT_AUCTION_WINDOWS;
  }
  return buildAuctionWindows(hours);
}

function auctionSpecFor(kind: CallAuctionKind, hours: TradingHours = DEFAULT_TRADING_HOURS): CallAuctionWindowSpec {
  return auctionWindowsFor(hours).find((window) => window.kind === kind)!;
}

export function callAuctionMarket(kind: CallAuctionKind): ViMarket {
  return kind === "nxt_after" ? "nxt" : "krx";
}

export function activeCallAuction(
  nowSec: UnixSeconds,
  venue: Venue,
  nxtEnabled: boolean,
  krxClosed = false,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): CallAuctionWindow | null {
  if (!isMarketOpen(nowSec)) return null;
  const second = secondOfDay(nowSec);
  const closingAuctionMaxEnd = sessionSchedule(hours).closingAuctionMaxEnd;
  for (const window of auctionWindowsFor(hours)) {
    if (window.market === "krx") {
      if (venue === "nxt") continue;
      const start = venue === "combined" ? window.combinedStartSecond : window.startSecond;
      const inWindow =
        (second >= start && second < window.endSecond) ||
        (window.kind === "closing" && !krxClosed && second >= window.endSecond && second < closingAuctionMaxEnd);
      if (inWindow) {
        return start === window.startSecond ? window : { ...window, startSecond: start };
      }
    } else if (nxtEnabled && venue !== "krx") {
      if (second >= window.startSecond && second < window.endSecond) return window;
    }
  }
  return null;
}

export function isNxtAfterAuctionWindow(
  time: UnixSeconds,
  venue: Venue = "combined",
  nxtEnabled = false,
  krxClosed = false,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  return activeCallAuction(time, venue, nxtEnabled, krxClosed, hours)?.kind === "nxt_after";
}

export function isKrxCombinedCallAuction(
  time: UnixSeconds,
  krxClosed = false,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  return activeCallAuction(time, "combined", false, krxClosed, hours)?.market === "krx";
}

function viEventTime(vi: ViState): number {
  return vi.releasedAt ?? vi.triggeredAt ?? -1;
}

export function isKrxCloseFilledOnDay(
  krxClosedAt: UnixSeconds | null,
  at: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  return krxClosedAt !== null && kstDayOf(krxClosedAt) === kstDayOf(at) && secondOfDay(krxClosedAt) >= sessionSchedule(hours).regularClose;
}

export function viForExpected(
  venue: Venue,
  krxVi: ViState | null,
  nxtVi: ViState | null,
  nowSeconds?: UnixSeconds,
  frameTime?: UnixSeconds | null,
  krxClosed = false,
  frameKrxClosed = krxClosed,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): ViState | null {
  if (venue === "nxt") return nxtVi;
  if (venue === "krx") return krxVi;
  if (krxVi?.active) return krxVi;
  const krxAuction =
    (nowSeconds !== undefined && isKrxCombinedCallAuction(nowSeconds, krxClosed, hours)) ||
    (frameTime !== undefined && frameTime !== null && isKrxCombinedCallAuction(frameTime, frameKrxClosed, hours));
  if (krxAuction) return krxVi;
  if (nxtVi?.active) return nxtVi;
  if (krxVi !== null && nxtVi !== null && viEventTime(nxtVi) > viEventTime(krxVi)) return nxtVi;
  return krxVi ?? nxtVi;
}

export function kstDayOf(unixSeconds: UnixSeconds): number {
  return Math.floor((unixSeconds + KST_OFFSET_SECS) / DAY_SECS);
}

export interface ViStateLookup {
  get(code: SymbolCode, market: ViMarket): ViState | null;
}

export type ExpectedHistoryFetcher = (
  code: SymbolCode,
  venue: Venue,
  signal?: AbortSignal,
) => Promise<ExpectedHistoryDay>;

export function fetchExpectedHistory(
  code: SymbolCode,
  venue: Venue,
  signal?: AbortSignal,
): Promise<ExpectedHistoryDay> {
  const qs = `?venue=${encodeURIComponent(venue)}&day=today`;
  return getJson<ExpectedHistoryDay>(`/api/symbols/${encodeURIComponent(code)}/expected-history${qs}`, signal);
}

export interface StoredExpectedSession {
  readonly key: string;
  readonly code: SymbolCode;
  readonly market: ViMarket;
  readonly kind: ExpectedSessionKind;
  readonly triggeredAt: UnixSeconds | null;
  readonly startedAt: UnixSeconds | null;
  readonly endedAt: UnixSeconds | null;
  readonly vi: ExpectedViMeta | null;
  readonly outcome: ExpectedSessionOutcome | null;
  readonly points: readonly ExpectedPoint[];
  readonly kstDay: number;
  readonly active: boolean;
}

interface InFlightHydrate {
  readonly promise: Promise<void>;
  readonly abort: AbortController;
  readonly generation: number;
}

function viSessionBucketKey(code: SymbolCode, market: ViMarket, triggeredAt: UnixSeconds | null): string {
  return `${code}:${market}:vi:${triggeredAt ?? "live"}`;
}

function callAuctionBucketKey(code: SymbolCode, market: ViMarket, kstDay: number, kind: CallAuctionKind): string {
  return `${code}:${market}:${kstDay}:${kind}`;
}

function maxPointsForKind(kind: ExpectedSessionKind): number {
  return kind === "vi" ? MAX_VI_POINTS : MAX_CALL_AUCTION_POINTS;
}

function sameSeries(a: readonly ExpectedPoint[], b: readonly ExpectedPoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.t !== right.t || left.price !== right.price || left.qty !== right.qty) return false;
  }
  return true;
}

export function appendExpectedPoint(
  series: readonly ExpectedPoint[],
  expected: FeedExpected | null,
  t: UnixSeconds,
  maxPoints: number = MAX_VI_POINTS,
): readonly ExpectedPoint[] {
  if (expected === null || !(expected.price > 0) || !Number.isFinite(expected.price)) return series;
  const qty = Number.isFinite(expected.qty) && expected.qty >= 0 ? expected.qty : 0;
  const last = series[series.length - 1];
  if (last !== undefined) {
    if (t < last.t) return series;
    if (t === last.t) {
      if (last.price === expected.price && last.qty === qty) return series;
      return [...series.slice(0, series.length - 1), { t, price: expected.price, qty }];
    }
    if (last.price === expected.price && last.qty === qty) return series;
  }
  const next = [...series, { t, price: expected.price, qty }];
  return next.length > maxPoints ? next.slice(next.length - maxPoints) : next;
}

export function mergeExpectedSeries(
  existing: readonly ExpectedPoint[],
  incoming: readonly ExpectedPoint[],
  maxPoints: number = MAX_VI_POINTS,
): readonly ExpectedPoint[] {
  if (incoming.length === 0) return existing;
  const bySecond = new Map<UnixSeconds, ExpectedPoint>();
  for (const point of incoming) {
    if (point.price > 0 && Number.isFinite(point.price) && Number.isFinite(point.qty) && point.qty >= 0) {
      bySecond.set(point.t, point);
    }
  }
  for (const point of existing) {
    if (point.price > 0 && Number.isFinite(point.price) && Number.isFinite(point.qty) && point.qty >= 0) {
      bySecond.set(point.t, point);
    }
  }
  const sorted = [...bySecond.values()].sort((a, b) => a.t - b.t);
  let merged: readonly ExpectedPoint[] = [];
  for (const point of sorted) {
    merged = appendExpectedPoint(merged, { price: point.price, qty: point.qty }, point.t, maxPoints);
  }
  return merged;
}

export class ExpectedHistoryStore {
  private readonly sessions = new Map<string, StoredExpectedSession>();
  private readonly activeKeys = new Set<string>();
  private readonly releasedViEndedAt = new Map<string, UnixSeconds | null>();
  private readonly listeners = new Map<SymbolCode, Set<() => void>>();
  private readonly inFlight = new Map<string, InFlightHydrate>();
  private readonly nxtEnabledByCode = new Map<SymbolCode, boolean>();
  private readonly krxCloseFilledAt = new Map<SymbolCode, UnixSeconds>();
  private resetGeneration = 0;
  private viEventVersion = 0;
  private hasViSnapshot = false;
  private latestKstDay: number | null = null;
  private readonly viLookup: ViStateLookup | undefined;
  private readonly fetcher: ExpectedHistoryFetcher;
  private readonly getTradingHours: () => TradingHoursByDate;

  constructor(
    socket?: Pick<MarketSocket, "onVi"> & Partial<Pick<MarketSocket, "onFeedTap">>,
    viLookup?: ViStateLookup,
    fetcher: ExpectedHistoryFetcher = fetchExpectedHistory,
    getTradingHours: () => TradingHoursByDate = () => useServerCalendarStore.getState().tradingHours,
  ) {
    this.viLookup = viLookup;
    this.fetcher = fetcher;
    this.getTradingHours = getTradingHours;
    socket?.onVi((event) => this.onEvent(event));
    socket?.onFeedTap?.((request, event) => this.onFeedTap(request, event));
  }

  setNxtEnabled(code: SymbolCode, nxtEnabled: boolean): void {
    if (this.nxtEnabledByCode.has(code)) this.nxtEnabledByCode.delete(code);
    this.nxtEnabledByCode.set(code, nxtEnabled);
    while (this.nxtEnabledByCode.size > MAX_EXPECTED_SESSIONS) {
      const oldest = this.nxtEnabledByCode.keys().next().value;
      if (oldest === undefined) break;
      this.nxtEnabledByCode.delete(oldest);
    }
  }

  private isNxtEnabled(code: SymbolCode, venue: Venue): boolean {
    const known = this.nxtEnabledByCode.get(code);
    if (known !== undefined) return known;
    return venue === "nxt";
  }

  krxCloseFilledAtFor(code: SymbolCode, kstDay: number): UnixSeconds | null {
    const stored = this.krxCloseFilledAt.get(code);
    if (stored === undefined || kstDayOf(stored) !== kstDay) return null;
    const hours = tradingHoursForDay(kstDay, this.getTradingHours());
    return secondOfDay(stored) >= sessionSchedule(hours).regularClose ? stored : null;
  }

  isKrxCloseFilled(code: SymbolCode, kstDay: number): boolean {
    return this.krxCloseFilledAtFor(code, kstDay) !== null;
  }

  private recordKrxCloseFill(code: SymbolCode, at: UnixSeconds): boolean {
    const hours = tradingHoursForTime(at, this.getTradingHours());
    const regularClose = sessionSchedule(hours).regularClose;
    if (secondOfDay(at) < regularClose) return false;
    const day = kstDayOf(at);
    if (this.latestKstDay !== null && day < this.latestKstDay) return false;
    this.advanceDay(day);
    const existing = this.krxCloseFilledAt.get(code);
    if (existing !== undefined && kstDayOf(existing) === day && secondOfDay(existing) >= regularClose && existing <= at) return false;
    if (existing !== undefined) this.krxCloseFilledAt.delete(code);
    this.krxCloseFilledAt.set(code, at);
    while (this.krxCloseFilledAt.size > MAX_EXPECTED_SESSIONS) {
      const oldest = this.krxCloseFilledAt.keys().next().value;
      if (oldest === undefined) break;
      this.krxCloseFilledAt.delete(oldest);
    }
    return true;
  }

  private onFeedTap(request: FeedRequest, event: FeedEvent): void {
    if (request.kind === "trades" && event.type === "feed_trades") {
      const requestVenue = request.venue ?? "combined";
      const nxtEnabled = this.isNxtEnabled(request.symbol, requestVenue);
      const tradingHours = this.getTradingHours();
      let changed = false;
      for (const trade of event.trades) {
        const isKrx =
          trade.venue === "krx" ||
          (trade.venue === null && (requestVenue === "krx" || !nxtEnabled));
        const hours = tradingHoursForTime(trade.t, tradingHours);
        if (isKrx && secondOfDay(trade.t) >= sessionSchedule(hours).regularClose) {
          if (this.recordKrxCloseFill(request.symbol, trade.t)) changed = true;
        }
      }
      if (changed) this.notify(request.symbol);
      return;
    }
    if (request.kind !== "book" || event.type !== "feed_book" || event.book.expected === null) return;
    const venue = request.venue ?? "combined";
    const hours = tradingHoursForTime(event.book.t, this.getTradingHours());
    const krxClosedAt = this.krxCloseFilledAtFor(request.symbol, kstDayOf(event.book.t));
    const krxClosed = isKrxCloseFilledOnDay(krxClosedAt, event.book.t, hours) && krxClosedAt !== null && event.book.t >= krxClosedAt;
    if (this.viLookup !== undefined) {
      const selected = viForExpected(
        venue,
        this.viLookup.get(request.symbol, "krx"),
        this.viLookup.get(request.symbol, "nxt"),
        event.book.t,
        event.book.t,
        krxClosed,
        krxClosed,
        hours,
      );
      if (selected?.active) {
        this.record(request.symbol, selected.market, selected.triggeredAt, event.book.expected, event.book.t);
        return;
      }
    }
    const auction = activeCallAuction(event.book.t, venue, this.isNxtEnabled(request.symbol, venue), krxClosed, hours);
    if (auction !== null) {
      this.recordCallAuction(request.symbol, auction.kind, event.book.expected, event.book.t);
    }
  }

  get(code: SymbolCode, market: ViMarket, triggeredAt: UnixSeconds | null): readonly ExpectedPoint[] {
    const entry = this.sessions.get(viSessionBucketKey(code, market, triggeredAt));
    return entry?.points ?? EMPTY_EXPECTED_POINTS;
  }

  getCallAuction(code: SymbolCode, market: ViMarket, kstDay: number, kind: CallAuctionKind): readonly ExpectedPoint[] {
    const entry = this.sessions.get(callAuctionBucketKey(code, market, kstDay, kind));
    return entry?.points ?? EMPTY_EXPECTED_POINTS;
  }

  sessionsFor(code: SymbolCode): readonly StoredExpectedSession[] {
    const out: StoredExpectedSession[] = [];
    for (const entry of this.sessions.values()) {
      if (entry.code === code) out.push(entry);
    }
    return out;
  }

  subscribe(code: SymbolCode, listener: () => void): () => void {
    let set = this.listeners.get(code);
    if (!set) this.listeners.set(code, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(code) === set) this.listeners.delete(code);
    };
  }

  record(
    code: SymbolCode,
    market: ViMarket,
    triggeredAt: UnixSeconds | null,
    expected: FeedExpected | null,
    at: UnixSeconds,
  ): void {
    if (expected === null || !(expected.price > 0) || !Number.isFinite(expected.price)) return;
    if (triggeredAt !== null && at < triggeredAt) return;
    const day = kstDayOf(at);
    if (this.latestKstDay !== null && day < this.latestKstDay) return;
    this.advanceDay(day);
    const key = viSessionBucketKey(code, market, triggeredAt);
    const existing = this.sessions.get(key);
    const base = existing?.points ?? EMPTY_EXPECTED_POINTS;
    const next = appendExpectedPoint(base, expected, at, MAX_VI_POINTS);
    if (existing !== undefined && next === base) return;
    if (next.length === 0) return;
    this.put(key, {
      key,
      code,
      market,
      kind: "vi",
      triggeredAt,
      startedAt: existing?.startedAt ?? triggeredAt,
      endedAt: existing?.endedAt ?? null,
      vi: existing?.vi ?? null,
      outcome: existing?.outcome ?? null,
      points: next,
      kstDay: day,
      active: this.activeKeys.has(key) || (existing?.active ?? false),
    });
    this.notify(code);
  }

  recordCallAuction(
    code: SymbolCode,
    kind: CallAuctionKind,
    expected: FeedExpected | null,
    at: UnixSeconds,
  ): void {
    if (expected === null || !(expected.price > 0) || !Number.isFinite(expected.price)) return;
    if (!isMarketOpen(at)) return;
    const hours = tradingHoursForTime(at, this.getTradingHours());
    const spec = auctionSpecFor(kind, hours);
    const sec = secondOfDay(at);
    const hardEnd = kind === "closing" ? sessionSchedule(hours).closingAuctionMaxEnd : spec.endSecond;
    if (sec < spec.startSecond || sec >= hardEnd) return;
    const market = callAuctionMarket(kind);
    const day = kstDayOf(at);
    if (this.latestKstDay !== null && day < this.latestKstDay) return;
    this.advanceDay(day);
    if (kind === "closing" && this.isKrxCloseFilled(code, day)) return;
    const key = callAuctionBucketKey(code, market, day, kind);
    const existing = this.sessions.get(key);
    const base = existing?.points ?? EMPTY_EXPECTED_POINTS;
    const next = appendExpectedPoint(base, expected, at, MAX_CALL_AUCTION_POINTS);
    if (existing !== undefined && next === base) return;
    if (next.length === 0) return;
    this.put(key, {
      key,
      code,
      market,
      kind,
      triggeredAt: null,
      startedAt: existing?.startedAt ?? null,
      endedAt: existing?.endedAt ?? null,
      vi: null,
      outcome: existing?.outcome ?? null,
      points: next,
      kstDay: day,
      active: existing?.active ?? true,
    });
    this.notify(code);
  }

  applyDay(day: ExpectedHistoryDay, viChangedDuringHydrate = false): void {
    if (day.sessions.length === 0) return;
    let changed = false;
    for (const session of day.sessions) {
      if (this.mergeSession(session, viChangedDuringHydrate)) changed = true;
    }
    if (changed) this.notify(day.symbol);
  }

  hydrate(code: SymbolCode, venue: Venue): Promise<void> {
    if (isIndexCode(code) || visitorRealtimeClosed()) return Promise.resolve();
    const cacheKey = `${code}:${venue}`;
    const pending = this.inFlight.get(cacheKey);
    if (pending !== undefined && pending.generation === this.resetGeneration) return pending.promise;
    const generation = this.resetGeneration;
    const startViVersion = this.viEventVersion;
    const abort = new AbortController();
    const promise = withReadRetry((s) => this.fetcher(code, venue, s ?? abort.signal), abort.signal)
      .then((day) => {
        if (this.resetGeneration !== generation || abort.signal.aborted) return;
        this.applyDay(day, this.viEventVersion !== startViVersion);
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.inFlight.get(cacheKey)?.promise === promise) this.inFlight.delete(cacheKey);
      });
    this.inFlight.set(cacheKey, { promise, abort, generation });
    return promise;
  }

  clear(): void {
    this.resetGeneration += 1;
    this.viEventVersion = 0;
    this.hasViSnapshot = false;
    for (const entry of this.inFlight.values()) entry.abort.abort();
    this.inFlight.clear();
    const cleared = new Set<SymbolCode>();
    for (const entry of this.sessions.values()) cleared.add(entry.code);
    for (const code of this.krxCloseFilledAt.keys()) cleared.add(code);
    this.sessions.clear();
    this.activeKeys.clear();
    this.releasedViEndedAt.clear();
    this.krxCloseFilledAt.clear();
    this.latestKstDay = null;
    if (cleared.size === 0) return;
    for (const code of cleared) this.notify(code);
  }

  private mergeSession(session: ExpectedSession, viChangedDuringHydrate = false): boolean {
    const day = kstDayOf(session.startedAt);
    if (this.latestKstDay !== null && day < this.latestKstDay) return false;
    this.advanceDay(day);
    const key =
      session.kind === "vi"
        ? viSessionBucketKey(session.symbol, session.market, session.startedAt)
        : callAuctionBucketKey(session.symbol, session.market, day, session.kind);
    const maxPoints = maxPointsForKind(session.kind);
    const valid = session.points.filter(
      (point) =>
        point.price > 0 &&
        Number.isFinite(point.price) &&
        Number.isFinite(point.qty) &&
        point.qty >= 0 &&
        (session.kind !== "vi" || point.t >= session.startedAt),
    );
    const existing = this.sessions.get(key);
    const base = existing?.points ?? EMPTY_EXPECTED_POINTS;
    const rawMerged = mergeExpectedSeries(base, valid, maxPoints);
    const dayHours = tradingHoursForDay(day, this.getTradingHours());
    const closingOutcome =
      session.kind === "closing" &&
      session.outcome !== null &&
      kstDayOf(session.outcome.t) === day &&
      secondOfDay(session.outcome.t) >= sessionSchedule(dayHours).regularClose
        ? session.outcome
        : null;
    const merged = closingOutcome === null ? rawMerged : rawMerged.filter((point) => point.t < closingOutcome.t);
    const knownReleased = session.kind === "vi" ? this.releasedViEndedAt.get(key) : undefined;
    const nextEndedAt = session.endedAt ?? existing?.endedAt ?? knownReleased ?? null;
    let active: boolean;
    if (nextEndedAt !== null) {
      active = false;
    } else if (session.kind === "vi") {
      if (this.activeKeys.has(key)) {
        active = true;
      } else if (existing !== undefined) {
        active = existing.active;
      } else if (this.releasedViEndedAt.has(key) || this.hasViSnapshot || viChangedDuringHydrate) {
        active = false;
      } else {
        active = true;
      }
    } else {
      active = true;
    }
    const next: StoredExpectedSession = {
      key,
      code: session.symbol,
      market: session.market,
      kind: session.kind,
      triggeredAt: session.kind === "vi" ? session.startedAt : null,
      startedAt: session.startedAt,
      endedAt: nextEndedAt,
      vi: session.vi ?? existing?.vi ?? null,
      outcome: session.outcome ?? existing?.outcome ?? null,
      points: merged,
      kstDay: day,
      active,
    };
    const fillRecorded = closingOutcome !== null && this.recordKrxCloseFill(session.symbol, closingOutcome.t);
    if (
      existing !== undefined &&
      sameSeries(base, merged) &&
      existing.endedAt === next.endedAt &&
      existing.outcome?.t === next.outcome?.t &&
      existing.active === next.active
    ) {
      return fillRecorded;
    }
    this.put(key, next);
    return true;
  }

  private onEvent(event: ViEvent): void {
    switch (event.type) {
      case "vi_reset":
        this.clear();
        return;
      case "vi_snapshot": {
        this.viEventVersion += 1;
        this.hasViSnapshot = true;
        const incomingActive = new Set<string>();
        const changedCodes = new Set<SymbolCode>();
        for (const state of event.states) {
          if (state.triggeredAt !== null) this.advanceDay(kstDayOf(state.triggeredAt));
          const key = viSessionBucketKey(state.symbol, state.market, state.triggeredAt);
          if (state.active) {
            incomingActive.add(key);
            this.releasedViEndedAt.delete(key);
          } else {
            this.releasedViEndedAt.set(key, state.releasedAt);
          }
          const existing = this.sessions.get(key);
          if (existing !== undefined) {
            const nextEndedAt = state.releasedAt ?? existing.endedAt;
            if (existing.active !== state.active || existing.endedAt !== nextEndedAt) {
              this.put(key, { ...existing, active: state.active, endedAt: nextEndedAt });
              changedCodes.add(state.symbol);
            }
          }
        }
        for (const [key, entry] of [...this.sessions]) {
          if (entry.kind === "vi" && entry.active && !incomingActive.has(key)) {
            this.put(key, { ...entry, active: false });
            changedCodes.add(entry.code);
          }
        }
        this.activeKeys.clear();
        for (const key of incomingActive) this.activeKeys.add(key);
        for (const code of changedCodes) this.notify(code);
        return;
      }
      case "vi_update": {
        this.viEventVersion += 1;
        const { state } = event;
        if (state.triggeredAt !== null) this.advanceDay(kstDayOf(state.triggeredAt));
        const key = viSessionBucketKey(state.symbol, state.market, state.triggeredAt);
        const changedCodes = new Set<SymbolCode>();
        if (state.active) {
          this.activeKeys.add(key);
          this.releasedViEndedAt.delete(key);
          for (const [otherKey, entry] of [...this.sessions]) {
            if (
              otherKey !== key
              && entry.kind === "vi"
              && entry.code === state.symbol
              && entry.market === state.market
              && entry.active
            ) {
              this.activeKeys.delete(otherKey);
              this.put(otherKey, { ...entry, active: false });
              changedCodes.add(state.symbol);
            }
          }
        } else {
          this.activeKeys.delete(key);
          this.releasedViEndedAt.set(key, state.releasedAt);
        }
        const existing = this.sessions.get(key);
        if (existing !== undefined) {
          const nextEndedAt = state.releasedAt ?? existing.endedAt;
          if (existing.active !== state.active || existing.endedAt !== nextEndedAt) {
            this.put(key, { ...existing, active: state.active, endedAt: nextEndedAt });
            changedCodes.add(state.symbol);
          }
        }
        for (const code of changedCodes) this.notify(code);
        return;
      }
    }
  }

  private advanceDay(day: number): void {
    if (this.latestKstDay !== null && day <= this.latestKstDay) return;
    const prev = this.latestKstDay;
    this.latestKstDay = day;
    if (prev === null) return;
    this.releasedViEndedAt.clear();
    const evicted = new Set<SymbolCode>();
    for (const [key, entry] of this.sessions) {
      if (entry.kstDay < day) {
        this.sessions.delete(key);
        this.activeKeys.delete(key);
        evicted.add(entry.code);
      }
    }
    for (const code of this.krxCloseFilledAt.keys()) evicted.add(code);
    this.krxCloseFilledAt.clear();
    for (const code of evicted) this.notify(code);
  }

  private put(key: string, entry: StoredExpectedSession): void {
    if (this.sessions.has(key)) this.sessions.delete(key);
    this.sessions.set(key, entry);
    this.evictOverLimit();
  }

  private evictOverLimit(): void {
    while (this.sessions.size > MAX_EXPECTED_SESSIONS) {
      let victimKey: string | null = null;
      for (const [key, entry] of this.sessions) {
        if (!this.activeKeys.has(key) && !entry.active) {
          victimKey = key;
          break;
        }
      }
      if (victimKey === null) {
        victimKey = this.sessions.keys().next().value ?? null;
      }
      if (victimKey === null) break;
      const removed = this.sessions.get(victimKey);
      this.sessions.delete(victimKey);
      this.activeKeys.delete(victimKey);
      if (removed !== undefined) this.notify(removed.code);
    }
  }

  private notify(code: SymbolCode): void {
    for (const listener of this.listeners.get(code) ?? []) listener();
  }
}
