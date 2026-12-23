import type { BookReplayCoverage } from "../api/generated/BookReplayCoverage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { TradePrint } from "../api/generated/TradePrint";
import type { TradeTape } from "../api/generated/TradeTape";
import type { TradeTapeOlder } from "../api/generated/TradeTapeOlder";
import type { Venue } from "../api/generated/Venue";
import { appendStrengths, replaceStrengthRange, type StrengthPoint } from "./strengthTrend";

export const MAX_TAPE_ROWS = 500;
export const MAX_HELD_ROWS = 5_000;
export const OLDER_PAGE_ROWS = 120;
export const LOAD_AHEAD_ROWS = 40;

export const tradeHistoryPath = (code: SymbolCode, venue: Venue, minWon = 0): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades?venue=${venue}&limit=${MAX_TAPE_ROWS}&pages=1${minWon > 0 ? `&min_amount=${minWon}` : ""}`;

export const olderTradesPath = (code: SymbolCode, venue: Venue, untilSecond: number, minWon: number, cursor?: string): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades/older?venue=${venue}&untilSec=${untilSecond}&minWon=${minWon}&limit=${OLDER_PAGE_ROWS}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

export const collectedTradesPath = (code: SymbolCode, venue: Venue): string => `${olderTradesPath(code, venue, MAX_SECOND_OF_DAY, 0)}&collectedOnly=1`;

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
  readonly toSecond: number;
}

export type TapeEntry = TradeRow | GapRow;

export interface TapeSegment {
  readonly rows: readonly TapeEntry[];
  readonly floorWon: number;
  readonly newestSecond: number;
  readonly oldestSecond: number;
  readonly upperSecond: number;
  readonly lowerSecond?: number;
  readonly upperCursor?: string;
}

export type TapeUnavailableReason = Exclude<BookReplayCoverage, "collected">;

export type TapeBottom =
  | { readonly kind: "idle" }
  | { readonly kind: "more"; readonly untilSecond: number; readonly floorWon: number; readonly cursor?: string }
  | { readonly kind: "loading"; readonly untilSecond: number; readonly floorWon: number }
  | { readonly kind: "failed"; readonly untilSecond: number; readonly floorWon: number; readonly cursor?: string }
  | { readonly kind: "start-of-day" }
  | { readonly kind: "capped" }
  | { readonly kind: "unavailable"; readonly reason: TapeUnavailableReason };

export type OlderRequestState =
  | { readonly kind: "loading"; readonly untilSecond: number; readonly floorWon: number }
  | { readonly kind: "failed"; readonly untilSecond: number; readonly floorWon: number; readonly cursor?: string };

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
  readonly emptyHistoryFloor: number;
  readonly startOfDayFloor: number | null;
  readonly bottom: TapeBottom;
  readonly olderRequest: OlderRequestState | null;
  readonly historyVenue: Venue | null;
  readonly historyTotals: VenueTotals;
  readonly liveTotals: VenueTotals;
  readonly holding: boolean;
  readonly firstLiveSecond: number | null;
  readonly strength: number | null;
  readonly strengthTrend: readonly StrengthPoint[];
  readonly sameTimeRatio: number | null;
  readonly lastTrade: LastTrade | null;
  readonly nextKey: number;
}

export const emptyTape: TapeState = {
  head: [],
  pending: [],
  pendingOverflowed: false,
  segments: [],
  emptyHistoryFloor: 0,
  startOfDayFloor: null,
  bottom: { kind: "idle" },
  olderRequest: null,
  historyVenue: null,
  historyTotals: NO_TOTALS,
  liveTotals: NO_TOTALS,
  holding: false,
  firstLiveSecond: null,
  strength: null,
  strengthTrend: [],
  sameTimeRatio: null,
  lastTrade: null,
  nextKey: 0,
};

export type TapeAction =
  | { type: "history"; tape: TradeTape; floorWon?: number; restart?: boolean }
  | { type: "older-start"; untilSecond: number; floorWon: number }
  | { type: "older"; page: TradeTapeOlder; floorWon: number; untilSecond: number }
  | { type: "older-failed"; untilSecond: number; floorWon: number; cursor?: string }
  | { type: "older-abort" }
  | { type: "live"; trades: readonly FeedTrade[]; receivedAt: number }
  | { type: "hold" }
  | { type: "release" }
  | { type: "reset" };

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;
export const MAX_SECOND_OF_DAY = DAY_SECONDS - 1;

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

export interface OpeningTape {
  readonly tape: TradeTape;
  readonly restart: boolean;
}

export interface CollectedOpening {
  readonly venue: Venue;
  readonly newestSecond: number;
}

export function joinCollectedOpening(tape: TradeTape, collected: CollectedOpening | null): OpeningTape {
  const oldest = tape.trades.at(-1);
  if (collected === null) return { tape, restart: false };
  if (collected.venue !== tape.venue) return { tape, restart: true };
  if (oldest === undefined) return { tape, restart: false };
  const incompleteSecond = tape.nextUntilSec ?? parseClockSecond(oldest.time)! - 1;
  const complete = tape.trades.filter((trade) => parseClockSecond(trade.time)! > incompleteSecond);
  if (complete.length === 0 || collected.newestSecond <= incompleteSecond) return { tape, restart: true };
  return { tape: { ...tape, trades: complete }, restart: false };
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

function totalsForVenue(totals: VenueTotals, venue: Venue): number {
  if (venue === "combined") return totals.krx + totals.nxt + totals.unknown;
  return venue === "krx" ? totals.krx : totals.nxt;
}

export function liveQuantity(state: TapeState, venue: Venue): number {
  return totalsForVenue(state.liveTotals, venue);
}

export interface DayVolumeAnchor {
  readonly venue: Venue;
  readonly updatedAt: number;
  readonly summaryVolume: number;
  readonly liveTotals: VenueTotals;
}

export function syncDayVolumeAnchor(
  anchor: DayVolumeAnchor | null,
  venue: Venue,
  summaryVolume: number | null,
  updatedAt: number,
  liveTotals: VenueTotals,
): DayVolumeAnchor | null {
  if (summaryVolume === null) return null;
  const liveReset =
    anchor !== null &&
    (liveTotals.krx < anchor.liveTotals.krx ||
      liveTotals.nxt < anchor.liveTotals.nxt ||
      liveTotals.unknown < anchor.liveTotals.unknown);
  if (
    anchor !== null &&
    !liveReset &&
    anchor.venue === venue &&
    anchor.updatedAt === updatedAt &&
    anchor.summaryVolume === summaryVolume
  ) {
    return anchor;
  }
  return { venue, updatedAt, summaryVolume, liveTotals };
}

export function cumulativeQuantity(state: TapeState, venue: Venue): number {
  if (venue === "combined") return [state.historyTotals, state.liveTotals].reduce((sum, t) => sum + t.krx + t.nxt + t.unknown, 0);
  const own = (t: VenueTotals) => (venue === "krx" ? t.krx : t.nxt);
  return own(state.historyTotals) + state.historyTotals.unknown + own(state.liveTotals);
}

export function cumulativeDayVolume(
  state: TapeState,
  venue: Venue,
  daySummaryVolume: number | null,
  anchorLiveTotals: VenueTotals = NO_TOTALS,
): number {
  if (daySummaryVolume === null) return cumulativeQuantity(state, venue);
  const delta = Math.max(0, liveQuantity(state, venue) - totalsForVenue(anchorLiveTotals, venue));
  return daySummaryVolume + delta;
}

export function heldRowCount(state: TapeState): number {
  let total = state.head.length;
  for (const segment of state.segments) total += segment.rows.length;
  return total;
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

function historyUpperSecond(state: TapeState): number {
  if (!state.holding && state.firstLiveSecond !== null) {
    return Math.max(0, state.firstLiveSecond - 1);
  }
  return MAX_SECOND_OF_DAY;
}

function segmentLowerSecond(segment: TapeSegment): number {
  return segment.lowerSecond ?? segment.oldestSecond;
}

function makeSegment(
  rows: readonly TapeEntry[],
  floorWon: number,
  upperSecond?: number,
  upperCursor?: string,
  lowerSecond?: number,
): TapeSegment {
  const [newestSecond, oldestSecond] = secondBounds(rows);
  const coveredUpper = upperSecond === undefined ? newestSecond : Math.max(newestSecond, Math.min(upperSecond, MAX_SECOND_OF_DAY));
  const coveredLower = lowerSecond === undefined ? oldestSecond : Math.min(oldestSecond, Math.max(0, lowerSecond));
  return {
    rows,
    floorWon,
    newestSecond,
    oldestSecond,
    upperSecond: coveredUpper,
    ...(coveredLower < oldestSecond ? { lowerSecond: coveredLower } : {}),
    ...(upperCursor !== undefined ? { upperCursor } : {}),
  };
}

function mergeTwoSegments(upper: TapeSegment, lower: TapeSegment): TapeSegment {
  const oldestSecond = Math.min(upper.oldestSecond, lower.oldestSecond);
  const coveredLower = Math.min(segmentLowerSecond(upper), segmentLowerSecond(lower));
  return {
    rows: [...upper.rows, ...lower.rows],
    floorWon: upper.floorWon,
    newestSecond: Math.max(upper.newestSecond, lower.newestSecond),
    oldestSecond,
    upperSecond: Math.max(upper.upperSecond, lower.upperSecond),
    ...(coveredLower < oldestSecond ? { lowerSecond: coveredLower } : {}),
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

export interface RangeReplaceResult {
  readonly segments: readonly TapeSegment[];
  readonly hasBelow: boolean;
}

export function replaceSecondRangeDetailed(
  segments: readonly TapeSegment[],
  incomingRows: readonly TapeEntry[],
  floorWon: number,
  fromSecond: number,
  toSecondExclusive: number,
  belowUpperCursor?: string,
): RangeReplaceResult {
  const above: TapeSegment[] = [];
  const below: TapeSegment[] = [];
  let effectiveUpperExclusive = toSecondExclusive;

  for (const segment of segments) {
    if (segment.floorWon < floorWon) {
      above.push(segment);
      effectiveUpperExclusive = Math.min(effectiveUpperExclusive, segmentLowerSecond(segment));
      continue;
    }
    const upper = segment.rows.filter((entry) => entrySecond(entry) >= effectiveUpperExclusive);
    const lower = segment.rows.filter((entry) => entrySecond(entry) < fromSecond);
    if (upper.length > 0) {
      const upperLower = Math.max(effectiveUpperExclusive, segmentLowerSecond(segment));
      above.push(makeSegment(upper, segment.floorWon, segment.upperSecond, undefined, upperLower));
    }
    if (lower.length > 0) {
      const lowerUpper = fromSecond > 0 ? Math.min(segment.upperSecond, fromSecond - 1) : segment.upperSecond;
      const cursor = below.length === 0 ? belowUpperCursor : undefined;
      below.push(makeSegment(lower, segment.floorWon, lowerUpper, cursor, segmentLowerSecond(segment)));
    }
  }

  const keptIncoming =
    effectiveUpperExclusive === toSecondExclusive
      ? incomingRows
      : incomingRows.filter((entry) => entrySecond(entry) < effectiveUpperExclusive);
  const baseUpper = effectiveUpperExclusive === Infinity ? MAX_SECOND_OF_DAY : Math.max(0, effectiveUpperExclusive - 1);
  const incomingUpper = segments.reduce(
    (maxUpper, segment) =>
      segment.floorWon === floorWon && segmentLowerSecond(segment) <= effectiveUpperExclusive
        ? Math.max(maxUpper, segment.upperSecond)
        : maxUpper,
    baseUpper,
  );
  const added = keptIncoming.length > 0 ? [makeSegment(keptIncoming, floorWon, incomingUpper, undefined, fromSecond)] : [];
  if (added.length === 0 && above.length > 0) {
    const lastAbove = above[above.length - 1]!;
    const lastLower = segmentLowerSecond(lastAbove);
    if (lastAbove.floorWon === floorWon && effectiveUpperExclusive >= lastLower && fromSecond < lastLower) {
      above[above.length - 1] = { ...lastAbove, lowerSecond: Math.max(0, fromSecond) };
    }
  }
  return {
    segments: mergeAdjacentSegments([...above, ...added, ...below]),
    hasBelow: below.length > 0,
  };
}

export function replaceSecondRange(
  segments: readonly TapeSegment[],
  incomingRows: readonly TapeEntry[],
  floorWon: number,
  fromSecond: number,
  toSecondExclusive: number,
): readonly TapeSegment[] {
  return replaceSecondRangeDetailed(segments, incomingRows, floorWon, fromSecond, toSecondExclusive).segments;
}

const FLOOR_STEPS = [0, 30_000_000, 100_000_000] as const;

function nextFloorStep(floorWon: number): number | null {
  for (const step of FLOOR_STEPS) {
    if (step > floorWon) return step;
  }
  return null;
}

function trimHeldRows(state: TapeState): TapeState {
  if (state.holding) return state;
  let held = heldRowCount(state);
  if (held <= MAX_HELD_ROWS || state.segments.length === 0) return state;

  const segments = [...state.segments];
  let bottom = state.bottom;
  let changed = false;

  while (held > MAX_HELD_ROWS && segments.length > 0) {
    const last = segments[segments.length - 1]!;
    const nextFloor = nextFloorStep(last.floorWon);
    if (nextFloor !== null) {
      const kept = last.rows.filter((entry) => entry.kind === "trade" && passesMinAmount(entry, nextFloor));
      held -= last.rows.length - kept.length;
      changed = true;
      if (kept.length === 0) {
        segments.pop();
        if (bottom.kind === "start-of-day") {
          const tail = segments[segments.length - 1];
          const untilSecond = tail !== undefined ? tail.oldestSecond : last.upperSecond;
          bottom = { kind: "more", untilSecond, floorWon: tail ? tail.floorWon : nextFloor };
        }
      } else {
        segments[segments.length - 1] = makeSegment(kept, nextFloor, last.upperSecond);
      }
    } else {
      const excess = held - MAX_HELD_ROWS;
      const keepCount = Math.max(0, last.rows.length - excess);
      changed = true;
      if (keepCount === 0) {
        segments.pop();
        held -= last.rows.length;
      } else {
        segments[segments.length - 1] = makeSegment(last.rows.slice(0, keepCount), last.floorWon, last.upperSecond);
        held -= last.rows.length - keepCount;
      }
      const tail = segments[segments.length - 1];
      const untilSecond = tail !== undefined ? tail.oldestSecond : state.head.length > 0 ? secondBounds(state.head)[1] : 0;
      bottom = { kind: "more", untilSecond, floorWon: tail ? tail.floorWon : last.floorWon };
    }
  }

  if (!changed) return state;
  const merged = mergeAdjacentSegments(segments);
  return {
    ...state,
    segments: merged,
    bottom,
    startOfDayFloor: bottom.kind === "start-of-day" ? state.startOfDayFloor : null,
    historyTotals: historyTotalsOf(merged),
  };
}

function settleHistory(state: TapeState): TapeState {
  if (state.holding || state.firstLiveSecond === null || state.segments.length === 0) return state;
  const cutoff = state.firstLiveSecond;
  const cappedUpper = Math.max(0, cutoff - 1);
  let changed = false;
  const nextSegments: TapeSegment[] = [];
  for (const segment of state.segments) {
    if (segment.newestSecond < cutoff && segment.upperSecond < cutoff) {
      nextSegments.push(segment);
      continue;
    }
    const kept = segment.rows.filter((entry) => entry.kind !== "trade" || entry.origin !== "history" || entry.secondOfDay < cutoff);
    const nextUpper = Math.min(segment.upperSecond, cappedUpper);
    if (kept.length !== segment.rows.length || nextUpper !== segment.upperSecond) changed = true;
    if (kept.length > 0) {
      nextSegments.push(kept.length === segment.rows.length ? { ...segment, upperSecond: nextUpper } : makeSegment(kept, segment.floorWon, nextUpper));
    }
  }
  if (!changed) return state;
  return { ...state, segments: nextSegments, historyTotals: historyTotalsOf(nextSegments) };
}

function tradePrintRows(trades: readonly TradePrint[], startKey: number): TradeRow[] {
  const rows: TradeRow[] = [];
  trades.forEach((print: TradePrint, index) => {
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
  return trimHeldRows({ ...state, head, segments, bottom });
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

function lastNumber(trades: readonly FeedTrade[], pick: (trade: FeedTrade) => number | null | undefined): number | null {
  for (let index = trades.length - 1; index >= 0; index--) {
    const value = pick(trades[index]!);
    if (value != null) return value;
  }
  return null;
}

function historyStrength(trades: readonly TradePrint[], upperBound: number): number | null {
  for (const print of trades) {
    const second = parseClockSecond(print.time);
    if (second === null || second >= upperBound) continue;
    if (print.strength !== undefined && print.strength !== null && Number.isFinite(print.strength)) {
      return print.strength;
    }
  }
  return null;
}

function historyStrengthPoints(trades: readonly TradePrint[], upperBound: number): StrengthPoint[] {
  return trades
    .flatMap((print) => {
      const second = parseClockSecond(print.time);
      if (second === null || second >= upperBound || print.strength == null || !Number.isFinite(print.strength)) return [];
      return [{ second, value: print.strength }];
    })
    .reverse();
}

const liveStrengthPoints = (trades: readonly FeedTrade[]): StrengthPoint[] =>
  trades.flatMap((trade) => (trade.strength === null ? [] : [{ second: secondOfDay(trade.t), value: trade.strength }]));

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
  const strengthTrend = appendStrengths(state.strengthTrend, liveStrengthPoints(trades));
  const sameTimeRatio = lastNumber(trades, (trade) => trade.sameTimeRatio) ?? state.sameTimeRatio;
  const last = trades[trades.length - 1]!;
  const added = withNewest({ ...state, firstLiveSecond, strength, strengthTrend, sameTimeRatio, lastTrade: { price: last.price, t: last.t }, nextKey: state.nextKey + rows.length }, rows.toReversed());
  const next = { ...added, liveTotals: rows.reduce(addTotals, state.liveTotals) };
  return isFirstLive ? settleHistory(next) : next;
}

export function tapeReducer(state: TapeState, action: TapeAction): TapeState {
  switch (action.type) {
    case "reset":
      return { ...emptyTape, nextKey: state.nextKey };
    case "history": {
      if (action.restart === true) {
        const cleared = { ...state, segments: [], emptyHistoryFloor: 0, startOfDayFloor: null, bottom: emptyTape.bottom, olderRequest: null, historyTotals: NO_TOTALS };
        return tapeReducer(cleared, { ...action, restart: false });
      }
      const floorWon = action.floorWon ?? 0;
      const rows = tradePrintRows(action.tape.trades, state.nextKey);
      const nextKey = state.nextKey + action.tape.trades.length;
      const upperBound = !state.holding && state.firstLiveSecond !== null ? state.firstLiveSecond : Infinity;
      const fromHistory = historyStrength(action.tape.trades, upperBound);
      const strength = state.firstLiveSecond !== null ? (state.strength ?? fromHistory) : (fromHistory ?? state.strength);
      const strengthTrend = replaceStrengthRange(state.strengthTrend, historyStrengthPoints(action.tape.trades, upperBound));
      const filtered = upperBound === Infinity ? rows : rows.filter((row) => row.secondOfDay < upperBound);
      if (filtered.length === 0) {
        const emptyBottom: TapeBottom =
          state.segments.length === 0 &&
          (state.bottom.kind === "idle" || state.bottom.kind === "more") &&
          action.tape.nextCursor !== undefined &&
          action.tape.nextUntilSec !== undefined
            ? { kind: "more", untilSecond: action.tape.nextUntilSec, floorWon, cursor: action.tape.nextCursor }
            : state.bottom;
        const emptyHistoryFloor =
          state.segments.length === 0
            ? state.emptyHistoryFloor === 0
              ? floorWon
              : Math.min(state.emptyHistoryFloor, floorWon)
            : 0;
        return { ...state, bottom: emptyBottom, emptyHistoryFloor, historyVenue: action.tape.venue, strength, strengthTrend, nextKey };
      }
      const [, oldestSecond] = secondBounds(filtered);
      const { segments, hasBelow } = replaceSecondRangeDetailed(state.segments, filtered, floorWon, oldestSecond, upperBound);
      const tail = segments[segments.length - 1];
      let bottom: TapeBottom = state.bottom;
      if ((state.bottom.kind === "idle" || state.bottom.kind === "more") && tail !== undefined && !hasBelow) {
        const untilSecond = action.tape.nextUntilSec ?? tail.oldestSecond;
        bottom =
          action.tape.nextCursor !== undefined
            ? { kind: "more", untilSecond, floorWon: tail.floorWon, cursor: action.tape.nextCursor }
            : { kind: "more", untilSecond, floorWon: tail.floorWon };
      }
      return trimHeldRows({
        ...state,
        segments,
        emptyHistoryFloor: 0,
        bottom,
        startOfDayFloor: bottom.kind === "start-of-day" ? state.startOfDayFloor : null,
        historyVenue: action.tape.venue,
        historyTotals: historyTotalsOf(segments),
        strength,
        strengthTrend,
        nextKey,
      });
    }
    case "older-start":
      return { ...state, olderRequest: { kind: "loading", untilSecond: action.untilSecond, floorWon: action.floorWon } };
    case "older-failed":
      return {
        ...state,
        olderRequest:
          action.cursor !== undefined
            ? { kind: "failed", untilSecond: action.untilSecond, floorWon: action.floorWon, cursor: action.cursor }
            : { kind: "failed", untilSecond: action.untilSecond, floorWon: action.floorWon },
      };
    case "older-abort":
      return state.olderRequest === null ? state : { ...state, olderRequest: null };
    case "older": {
      if (action.page.coverage !== "collected" && action.page.source !== "api") {
        return { ...state, bottom: { kind: "unavailable", reason: action.page.coverage }, olderRequest: null };
      }
      const rows = tradePrintRows(action.page.trades, state.nextKey);
      const nextKey = state.nextKey + action.page.trades.length;
      const liveCap = !state.holding && state.firstLiveSecond !== null ? state.firstLiveSecond : Infinity;
      const upperExclusive = Math.min(action.untilSecond + 1, liveCap);
      const fromSecond = action.page.nextUntilSec === null ? 0 : action.page.nextUntilSec + 1;
      const filtered = rows.filter((row) => row.secondOfDay >= fromSecond && row.secondOfDay < upperExclusive);
      const { segments, hasBelow } = replaceSecondRangeDetailed(
        state.segments,
        filtered,
        action.floorWon,
        fromSecond,
        upperExclusive,
        action.page.nextCursor,
      );
      const bottom: TapeBottom = hasBelow
        ? state.bottom
        : action.page.nextUntilSec === null
          ? { kind: "start-of-day" }
          : action.page.nextCursor !== undefined
            ? { kind: "more", untilSecond: action.page.nextUntilSec, floorWon: action.floorWon, cursor: action.page.nextCursor }
            : { kind: "more", untilSecond: action.page.nextUntilSec, floorWon: action.floorWon };
      const startOfDayFloor =
        bottom.kind === "start-of-day"
          ? hasBelow && state.bottom.kind === "start-of-day" && state.startOfDayFloor !== null
            ? Math.min(state.startOfDayFloor, action.floorWon)
            : action.floorWon
          : null;
      return trimHeldRows({
        ...state,
        segments,
        emptyHistoryFloor:
          segments.length > 0
            ? 0
            : state.emptyHistoryFloor === 0
              ? action.floorWon
              : Math.min(state.emptyHistoryFloor, action.floorWon),
        startOfDayFloor,
        bottom,
        olderRequest: null,
        historyTotals: historyTotalsOf(segments),
        nextKey,
      });
    }
    case "live":
      return liveTrades(state, action.trades, action.receivedAt);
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
          emptyHistoryFloor: 0,
          startOfDayFloor: null,
          historyTotals: NO_TOTALS,
          bottom: oldest === null ? { kind: "idle" } : { kind: "more", untilSecond: oldest, floorWon: 0 },
          olderRequest: null,
          firstLiveSecond: oldestTradeSecond(head),
          holding: false,
        };
      }
      const base = { ...state, pending: [], holding: false };
      const flushed = state.pending.length > 0 ? pushHead(base, state.pending) : base;
      return trimHeldRows(settleHistory(flushed));
    }
  }
}

export interface TapeView {
  readonly entries: readonly TapeEntry[];
  readonly bottom: TapeBottom;
  readonly blocked: boolean;
}

interface CachedSegmentView {
  readonly entries: readonly TapeEntry[];
  readonly blockedBottom: { readonly kind: "more"; readonly untilSecond: number; readonly floorWon: number; readonly cursor?: string } | null;
}

const segmentViewCache = new WeakMap<readonly TapeSegment[], Map<string, CachedSegmentView>>();

function filterSegments(segments: readonly TapeSegment[], venue: Venue, minWon: number): CachedSegmentView {
  let byKey = segmentViewCache.get(segments);
  const cacheKey = `${venue}:${minWon}`;
  const cached = byKey?.get(cacheKey);
  if (cached !== undefined) return cached;

  const entries: TapeEntry[] = [];
  let blockedBottom: { readonly kind: "more"; readonly untilSecond: number; readonly floorWon: number; readonly cursor?: string } | null = null;
  let previousSegment: TapeSegment | null = null;
  for (const segment of segments) {
    if (segment.floorWon > minWon) {
      const prevLower = previousSegment !== null ? segmentLowerSecond(previousSegment) : null;
      const gapUntil = prevLower !== null && prevLower > 0 ? prevLower - 1 : segment.upperSecond;
      const untilSecond = Math.max(segment.upperSecond, gapUntil);
      blockedBottom =
        untilSecond === segment.upperSecond && segment.upperCursor !== undefined
          ? { kind: "more", untilSecond, floorWon: minWon, cursor: segment.upperCursor }
          : { kind: "more", untilSecond, floorWon: minWon };
      break;
    }
    for (const entry of segment.rows) {
      if (keepEntry(entry, venue, minWon)) entries.push(entry);
    }
    previousSegment = segment;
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
  const emptyBlocked = segmentView.blockedBottom === null && state.segments.length === 0 && state.emptyHistoryFloor > minWon;
  const tail = state.segments.length > 0 ? state.segments[state.segments.length - 1] : undefined;
  const tailLower = tail !== undefined ? segmentLowerSecond(tail) : 0;
  const startOfDayBlocked =
    segmentView.blockedBottom === null &&
    !emptyBlocked &&
    state.bottom.kind === "start-of-day" &&
    state.startOfDayFloor !== null &&
    state.startOfDayFloor > minWon &&
    tail !== undefined &&
    tailLower > 0;
  const blocked = segmentView.blockedBottom !== null || emptyBlocked || startOfDayBlocked;

  let baseBottom: TapeBottom;
  if (segmentView.blockedBottom !== null) {
    baseBottom = state.bottom.kind === "unavailable" ? state.bottom : segmentView.blockedBottom;
  } else if (emptyBlocked) {
    baseBottom =
      state.bottom.kind === "unavailable"
        ? state.bottom
        : { kind: "more", untilSecond: historyUpperSecond(state), floorWon: minWon };
  } else if (startOfDayBlocked) {
    baseBottom = { kind: "more", untilSecond: tailLower - 1, floorWon: minWon };
  } else {
    baseBottom =
      state.bottom.kind === "more" && state.bottom.floorWon !== minWon
        ? state.bottom.floorWon < minWon && state.bottom.cursor !== undefined
          ? { kind: "more", untilSecond: state.bottom.untilSecond, floorWon: minWon, cursor: state.bottom.cursor }
          : { kind: "more", untilSecond: state.bottom.untilSecond, floorWon: minWon }
        : state.bottom;
  }

  let bottom: TapeBottom = baseBottom;
  if (
    state.olderRequest !== null &&
    baseBottom.kind === "more" &&
    state.olderRequest.floorWon === minWon &&
    state.olderRequest.untilSecond === baseBottom.untilSecond
  ) {
    bottom = state.olderRequest;
  } else if (bottom.kind === "more" && heldRowCount(state) >= MAX_HELD_ROWS && (state.holding || !blocked)) {
    bottom = { kind: "capped" };
  }

  return { entries, bottom, blocked };
}

export function pendingTradeCount(state: TapeState, venue: Venue, minWon: number): number {
  if (!state.holding || state.pending.length === 0) return 0;
  let count = 0;
  for (const entry of state.pending) {
    if (entry.kind === "trade" && matchesVenue(entry, venue) && passesMinAmount(entry, minWon)) count++;
  }
  return count;
}

