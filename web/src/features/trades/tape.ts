import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { TradePrint } from "../../api/generated/TradePrint";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { Venue } from "../../api/generated/Venue";

export const MAX_TAPE_ROWS = 500;
export const RECENT_RATIO_ROWS = 100;

export const MIN_AMOUNT_OPTIONS = [
  { value: "all", label: "전체", won: 0 },
  { value: "30m", label: "3천만", won: 30_000_000 },
  { value: "100m", label: "1억", won: 100_000_000 },
] as const;

export type MinAmountKey = (typeof MIN_AMOUNT_OPTIONS)[number]["value"];
export const isMinAmountKey = (x: unknown): x is MinAmountKey => MIN_AMOUNT_OPTIONS.some((o) => o.value === x);

export const minAmountWon = (key: MinAmountKey): number => MIN_AMOUNT_OPTIONS.find((o) => o.value === key)!.won;

export type TradeSide = "buy" | "sell" | "none";
export type TradeOrigin = "history" | "live";

export interface TradeRow {
  readonly kind: "trade";
  readonly key: string;
  readonly origin: TradeOrigin;
  readonly secondOfDay: number;
  readonly price: number;
  readonly quantity: number;
  readonly side: TradeSide;
  readonly venue: Venue | null;
  readonly receivedAt: number;
}

export interface LastTrade {
  readonly price: number;
  readonly t: number;
}

export interface GapRow {
  readonly kind: "gap";
  readonly key: string;
  readonly fromSecond: number;
  readonly toSecond: number | null;
}

export type TapeEntry = TradeRow | GapRow;

export interface TapeSegment {
  readonly rows: readonly TapeEntry[];
  readonly floorWon: number;
  readonly newestSecond: number;
  readonly oldestSecond: number;
}

export type TapeBottom =
  | { readonly kind: "idle" }
  | { readonly kind: "more"; readonly untilSecond: number; readonly floorWon: number }
  | { readonly kind: "loading"; readonly untilSecond: number; readonly floorWon: number }
  | { readonly kind: "failed"; readonly untilSecond: number; readonly floorWon: number }
  | { readonly kind: "start-of-day" }
  | { readonly kind: "capped" }
  | { readonly kind: "unavailable" };

export interface VenueTotals {
  readonly krx: number;
  readonly nxt: number;
  readonly unknown: number;
}

const NO_TOTALS: VenueTotals = { krx: 0, nxt: 0, unknown: 0 };

export interface TapeState {
  readonly head: readonly TapeEntry[];
  readonly pending: readonly TapeEntry[];
  readonly pendingOverflowed: boolean;
  readonly segments: readonly TapeSegment[];
  readonly bottom: TapeBottom;
  readonly historyVenue: Venue | null;
  readonly historyTotals: VenueTotals;
  readonly liveTotals: VenueTotals;
  readonly holding: boolean;
  readonly firstLiveSecond: number | null;
  readonly strength: number | null;
  readonly sameTimeRatio: number | null;
  readonly lastTrade: LastTrade | null;
  readonly nextKey: number;
}

export const emptyTape: TapeState = {
  head: [],
  pending: [],
  pendingOverflowed: false,
  segments: [],
  bottom: { kind: "idle" },
  historyVenue: null,
  historyTotals: NO_TOTALS,
  liveTotals: NO_TOTALS,
  holding: false,
  firstLiveSecond: null,
  strength: null,
  sameTimeRatio: null,
  lastTrade: null,
  nextKey: 0,
};

export type TapeAction =
  | { type: "history"; tape: TradeTape; floorWon?: number }
  | { type: "live"; trades: readonly FeedTrade[]; receivedAt: number }
  | { type: "link"; live: boolean; at: number }
  | { type: "resync"; at: number }
  | { type: "hold" }
  | { type: "release" }
  | { type: "reset" };

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;

export const secondOfDay = (unixSeconds: number): number => (((Math.floor(unixSeconds) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;

export function parseClockSecond(clock: string): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(clock);
  if (match === null) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function formatSecond(second: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(second / 3600))}:${two(Math.floor((second % 3600) / 60))}:${two(second % 60)}`;
}

const sideOf = (signedQuantity: number): TradeSide => (signedQuantity > 0 ? "buy" : signedQuantity < 0 ? "sell" : "none");

export const entrySecond = (entry: TapeEntry): number => (entry.kind === "trade" ? entry.secondOfDay : entry.fromSecond);

export const amountWon = (row: Pick<TradeRow, "price" | "quantity">): number => row.price * row.quantity;

export function matchesVenue(row: TradeRow, venue: Venue): boolean {
  if (venue === "combined") return true;
  if (row.venue === null) return row.origin === "history";
  return row.venue === venue;
}

export const passesMinAmount = (row: TradeRow, minWon: number): boolean => amountWon(row) >= minWon;

const keepEntry = (entry: TapeEntry, venue: Venue, minWon: number): boolean =>
  entry.kind === "gap" || (matchesVenue(entry, venue) && passesMinAmount(entry, minWon));

function addTotals(totals: VenueTotals, row: TradeRow): VenueTotals {
  if (row.venue === "krx") return { ...totals, krx: totals.krx + row.quantity };
  if (row.venue === "nxt") return { ...totals, nxt: totals.nxt + row.quantity };
  return { ...totals, unknown: totals.unknown + row.quantity };
}

export function liveQuantity(state: TapeState, venue: Venue): number {
  if (venue === "combined") return state.liveTotals.krx + state.liveTotals.nxt + state.liveTotals.unknown;
  return venue === "krx" ? state.liveTotals.krx : state.liveTotals.nxt;
}

export function cumulativeQuantity(state: TapeState, venue: Venue): number {
  if (venue === "combined") return [state.historyTotals, state.liveTotals].reduce((sum, t) => sum + t.krx + t.nxt + t.unknown, 0);
  const own = (t: VenueTotals) => (venue === "krx" ? t.krx : t.nxt);
  return own(state.historyTotals) + state.historyTotals.unknown + own(state.liveTotals);
}

export function cumulativeDayVolume(state: TapeState, venue: Venue, daySummaryVolume: number | null): number {
  if (daySummaryVolume === null) return cumulativeQuantity(state, venue);
  return daySummaryVolume + liveQuantity(state, venue);
}

function historyTotalsOf(segments: readonly TapeSegment[]): VenueTotals {
  let totals = NO_TOTALS;
  for (const segment of segments) {
    for (const entry of segment.rows) {
      if (entry.kind === "trade" && entry.origin === "history") {
        totals = addTotals(totals, entry);
      }
    }
  }
  return totals;
}

function secondBounds(rows: readonly TapeEntry[]): readonly [number, number] {
  let newest = -Infinity;
  let oldest = Infinity;
  for (const entry of rows) {
    const sec = entrySecond(entry);
    if (sec > newest) newest = sec;
    if (sec < oldest) oldest = sec;
  }
  return [newest, oldest];
}

function oldestTradeSecond(rows: readonly TapeEntry[]): number | null {
  let oldest = Infinity;
  for (const entry of rows) {
    if (entry.kind === "trade" && entry.secondOfDay < oldest) oldest = entry.secondOfDay;
  }
  return oldest === Infinity ? null : oldest;
}

function makeSegment(rows: readonly TapeEntry[], floorWon: number): TapeSegment {
  const [newestSecond, oldestSecond] = secondBounds(rows);
  return { rows, floorWon, newestSecond, oldestSecond };
}

function mergeTwoSegments(upper: TapeSegment, lower: TapeSegment): TapeSegment {
  return {
    rows: [...upper.rows, ...lower.rows],
    floorWon: upper.floorWon,
    newestSecond: Math.max(upper.newestSecond, lower.newestSecond),
    oldestSecond: Math.min(upper.oldestSecond, lower.oldestSecond),
  };
}

function mergeAdjacentSegments(segments: readonly TapeSegment[]): readonly TapeSegment[] {
  if (segments.length <= 1) return segments;
  const merged: TapeSegment[] = [];
  for (const segment of segments) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && previous.floorWon === segment.floorWon) {
      merged[merged.length - 1] = mergeTwoSegments(previous, segment);
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

export function replaceSecondRange(
  segments: readonly TapeSegment[],
  incomingRows: readonly TapeEntry[],
  floorWon: number,
  fromSecond: number,
  toSecondExclusive: number,
): readonly TapeSegment[] {
  const above: TapeSegment[] = [];
  const below: TapeSegment[] = [];
  let effectiveUpperExclusive = toSecondExclusive;

  for (const segment of segments) {
    if (segment.floorWon < floorWon) {
      above.push(segment);
      effectiveUpperExclusive = Math.min(effectiveUpperExclusive, segment.oldestSecond);
      continue;
    }
    const upper = segment.rows.filter((entry) => entrySecond(entry) >= effectiveUpperExclusive);
    const lower = segment.rows.filter((entry) => entrySecond(entry) < fromSecond);
    if (upper.length > 0) above.push(makeSegment(upper, segment.floorWon));
    if (lower.length > 0) below.push(makeSegment(lower, segment.floorWon));
  }

  const keptIncoming =
    effectiveUpperExclusive === toSecondExclusive
      ? incomingRows
      : incomingRows.filter((entry) => entrySecond(entry) < effectiveUpperExclusive);
  const added = keptIncoming.length > 0 ? [makeSegment(keptIncoming, floorWon)] : [];
  return mergeAdjacentSegments([...above, ...added, ...below]);
}

function settleHistory(state: TapeState): TapeState {
  if (state.holding || state.firstLiveSecond === null || state.segments.length === 0) return state;
  const cutoff = state.firstLiveSecond;
  let changed = false;
  const nextSegments: TapeSegment[] = [];
  for (const segment of state.segments) {
    if (segment.newestSecond < cutoff) {
      nextSegments.push(segment);
      continue;
    }
    const kept = segment.rows.filter((entry) => entry.kind !== "trade" || entry.origin !== "history" || entry.secondOfDay < cutoff);
    if (kept.length !== segment.rows.length) changed = true;
    if (kept.length > 0) nextSegments.push(kept.length === segment.rows.length ? segment : makeSegment(kept, segment.floorWon));
  }
  if (!changed) return state;
  return { ...state, segments: nextSegments, historyTotals: historyTotalsOf(nextSegments) };
}

function historyRows(tape: TradeTape, startKey: number): TradeRow[] {
  const rows: TradeRow[] = [];
  tape.trades.forEach((print: TradePrint, index) => {
    const second = parseClockSecond(print.time);
    if (second === null) return;
    rows.push({ kind: "trade", key: `h${startKey + index}`, origin: "history", secondOfDay: second, price: print.price, quantity: Math.abs(print.quantity), side: sideOf(print.quantity), venue: print.exchange, receivedAt: 0 });
  });
  return rows;
}

function pushHead(state: TapeState, entries: readonly TapeEntry[]): TapeState {
  const combined = [...entries, ...state.head];
  if (combined.length <= MAX_TAPE_ROWS) {
    return { ...state, head: combined };
  }
  const head = combined.slice(0, MAX_TAPE_ROWS);
  const spill = combined.slice(MAX_TAPE_ROWS);
  const spillSegment = makeSegment(spill, 0);
  const top = state.segments[0];
  const segments =
    top !== undefined && top.floorWon === 0
      ? [mergeTwoSegments(spillSegment, top), ...state.segments.slice(1)]
      : [spillSegment, ...state.segments];
  const tail = segments[segments.length - 1];
  const bottom =
    state.bottom.kind === "idle" && tail !== undefined
      ? { kind: "more" as const, untilSecond: tail.oldestSecond, floorWon: tail.floorWon }
      : state.bottom;
  return { ...state, head, segments, bottom };
}

function withNewest(state: TapeState, entries: readonly TapeEntry[]): TapeState {
  if (state.holding) {
    const next = [...entries, ...state.pending];
    if (next.length > MAX_TAPE_ROWS) {
      return { ...state, pending: next.slice(0, MAX_TAPE_ROWS), pendingOverflowed: true };
    }
    return { ...state, pending: next };
  }
  return pushHead(state, entries);
}

function newestEntry(state: TapeState): TapeEntry | undefined {
  return state.pending[0] ?? state.head[0];
}

function replaceNewest(state: TapeState, entry: TapeEntry): TapeState {
  if (state.pending.length > 0) {
    return { ...state, pending: [entry, ...state.pending.slice(1)] };
  }
  if (state.head.length > 0) {
    return { ...state, head: [entry, ...state.head.slice(1)] };
  }
  return state;
}

function lastNumber(trades: readonly FeedTrade[], pick: (trade: FeedTrade) => number | null | undefined): number | null {
  for (let index = trades.length - 1; index >= 0; index--) {
    const value = pick(trades[index]!);
    if (value != null) return value;
  }
  return null;
}

function liveTrades(state: TapeState, trades: readonly FeedTrade[], receivedAt: number): TapeState {
  if (trades.length === 0) return state;
  const rows: TradeRow[] = trades.map((trade, index) => ({
    kind: "trade",
    key: `l${state.nextKey + index}`,
    origin: "live",
    secondOfDay: secondOfDay(trade.t),
    price: trade.price,
    quantity: Math.abs(trade.qty),
    side: sideOf(trade.qty),
    venue: trade.venue,
    receivedAt,
  }));
  const isFirstLive = state.firstLiveSecond === null;
  const firstLiveSecond = state.firstLiveSecond ?? Math.min(...rows.map((row) => row.secondOfDay));
  const strength = lastNumber(trades, (trade) => trade.strength) ?? state.strength;
  const sameTimeRatio = lastNumber(trades, (trade) => trade.sameTimeRatio) ?? state.sameTimeRatio;
  const last = trades[trades.length - 1]!;
  const added = withNewest({ ...state, firstLiveSecond, strength, sameTimeRatio, lastTrade: { price: last.price, t: last.t }, nextKey: state.nextKey + rows.length }, rows.toReversed());
  const next = { ...added, liveTotals: rows.reduce(addTotals, state.liveTotals) };
  return isFirstLive ? settleHistory(next) : next;
}

function openGap(state: TapeState, at: number): TapeState {
  const newest = newestEntry(state);
  if (newest?.kind === "gap" && newest.toSecond === null) return state;
  const gap: GapRow = { kind: "gap", key: `g${state.nextKey}`, fromSecond: secondOfDay(at), toSecond: null };
  return withNewest({ ...state, nextKey: state.nextKey + 1 }, [gap]);
}

function closeGap(state: TapeState, at: number): TapeState {
  const newest = newestEntry(state);
  if (newest?.kind !== "gap" || newest.toSecond !== null) return state;
  return replaceNewest(state, { ...newest, toSecond: secondOfDay(at) });
}

export function tapeReducer(state: TapeState, action: TapeAction): TapeState {
  switch (action.type) {
    case "reset":
      return { ...emptyTape, nextKey: state.nextKey };
    case "history": {
      const floorWon = action.floorWon ?? 0;
      const rows = historyRows(action.tape, state.nextKey);
      const nextKey = state.nextKey + action.tape.trades.length;
      const upperBound = !state.holding && state.firstLiveSecond !== null ? state.firstLiveSecond : Infinity;
      const filtered = upperBound === Infinity ? rows : rows.filter((row) => row.secondOfDay < upperBound);
      if (filtered.length === 0) {
        return { ...state, historyVenue: action.tape.venue, nextKey };
      }
      const [, oldestSecond] = secondBounds(filtered);
      const segments = replaceSecondRange(state.segments, filtered, floorWon, oldestSecond, upperBound);
      const tail = segments[segments.length - 1];
      const bottom: TapeBottom =
        (state.bottom.kind === "idle" || state.bottom.kind === "more") && tail !== undefined
          ? { kind: "more", untilSecond: tail.oldestSecond, floorWon: tail.floorWon }
          : state.bottom;
      return {
        ...state,
        segments,
        bottom,
        historyVenue: action.tape.venue,
        historyTotals: historyTotalsOf(segments),
        nextKey,
      };
    }
    case "live":
      return liveTrades(state, action.trades, action.receivedAt);
    case "link":
      return action.live ? closeGap(state, action.at) : openGap(state, action.at);
    case "resync":
      return closeGap(openGap(state, action.at), action.at);
    case "hold":
      return state.holding ? state : { ...state, holding: true };
    case "release": {
      if (!state.holding && state.pending.length === 0 && !state.pendingOverflowed) return state;
      if (state.pendingOverflowed) {
        const head = state.pending;
        const oldest = head.length > 0 ? secondBounds(head)[1] : null;
        return {
          ...state,
          head,
          pending: [],
          pendingOverflowed: false,
          segments: [],
          historyTotals: NO_TOTALS,
          bottom: oldest === null ? { kind: "idle" } : { kind: "more", untilSecond: oldest, floorWon: 0 },
          firstLiveSecond: oldestTradeSecond(head),
          holding: false,
        };
      }
      const base = { ...state, pending: [], holding: false };
      const flushed = state.pending.length > 0 ? pushHead(base, state.pending) : base;
      return settleHistory(flushed);
    }
  }
}

export interface TapeView {
  readonly entries: readonly TapeEntry[];
  readonly bottom: TapeBottom;
}

interface CachedSegmentView {
  readonly entries: readonly TapeEntry[];
  readonly blockedBottom: TapeBottom | null;
}

const segmentViewCache = new WeakMap<readonly TapeSegment[], Map<string, CachedSegmentView>>();

function filterSegments(segments: readonly TapeSegment[], venue: Venue, minWon: number): CachedSegmentView {
  let byKey = segmentViewCache.get(segments);
  const cacheKey = `${venue}:${minWon}`;
  const cached = byKey?.get(cacheKey);
  if (cached !== undefined) return cached;

  const entries: TapeEntry[] = [];
  let blockedBottom: TapeBottom | null = null;
  for (const segment of segments) {
    if (segment.floorWon > minWon) {
      blockedBottom = { kind: "more", untilSecond: segment.newestSecond, floorWon: minWon };
      break;
    }
    for (const entry of segment.rows) {
      if (keepEntry(entry, venue, minWon)) entries.push(entry);
    }
  }
  const result: CachedSegmentView = { entries, blockedBottom };
  if (byKey === undefined) {
    byKey = new Map();
    segmentViewCache.set(segments, byKey);
  }
  byKey.set(cacheKey, result);
  return result;
}

export function visibleEntries(state: TapeState, venue: Venue, minWon: number): TapeView {
  const headEntries = state.head.filter((entry) => keepEntry(entry, venue, minWon));
  const segmentView = filterSegments(state.segments, venue, minWon);
  const entries = segmentView.entries.length === 0 ? headEntries : headEntries.length === 0 ? segmentView.entries : [...headEntries, ...segmentView.entries];
  const bottom: TapeBottom =
    segmentView.blockedBottom !== null
      ? segmentView.blockedBottom
      : state.bottom.kind === "more" && state.bottom.floorWon !== minWon
        ? { ...state.bottom, floorWon: minWon }
        : state.bottom;
  return { entries, bottom };
}

export function pendingTradeCount(state: TapeState, venue: Venue, minWon: number): number {
  if (!state.holding || state.pending.length === 0) return 0;
  let count = 0;
  for (const entry of state.pending) {
    if (entry.kind === "trade" && matchesVenue(entry, venue) && passesMinAmount(entry, minWon)) count++;
  }
  return count;
}

export interface BuySellSplit {
  readonly buy: number;
  readonly sell: number;
}

export function recentBuySell(entries: readonly TapeEntry[]): BuySellSplit {
  let buy = 0;
  let sell = 0;
  let seen = 0;
  for (const entry of entries) {
    if (entry.kind !== "trade") continue;
    if (seen++ >= RECENT_RATIO_ROWS) break;
    if (entry.side === "buy") buy += entry.quantity;
    else if (entry.side === "sell") sell += entry.quantity;
  }
  return { buy, sell };
}
