import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { ReplayVenueScope } from "../../api/generated/ReplayVenueScope";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { BarInterval } from "../../chart/crosshairSync";
import { gapContaining, kstDayBounds } from "../brokers/history";
import { resolveHistoryEdgeNotice, type HistoryEdge } from "../../lib/historyEdge";
import type { StrengthPoint } from "../../feed/strengthTrend";
import { secondOfDay, type GapRow, type TapeEntry, type TradeRow, type TradeSide } from "../../feed/tradeTape";
import { kstDateOf, remainingRefreshDelayMs, REPLAY_REASON } from "./replay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

export type TradesReplayView =
  | { readonly kind: "live" }
  | { readonly kind: "none"; readonly reason: string; readonly edge?: HistoryEdge }
  | {
      readonly kind: "past";
      readonly at: UnixSeconds;
      readonly venue: Venue;
      readonly venueScope?: ReplayVenueScope;
      readonly previousClose: number | null;
      readonly cumVolume: number;
      readonly strength: number | null;
      readonly strengthTrend: readonly StrengthPoint[];
      readonly entries: readonly TapeEntry[];
    };

export interface TradesReplayQueryState {
  readonly data: BookReplayTradesDay | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
}

export type BookReplayTradeTuple = readonly [number, number, number, number, number];

export const MAX_REPLAY_TRADES = 200;
const MAX_TRADE_STRENGTH = 500;
const STRENGTH_TREND_STEPS = 200;
const WON_30M = 30_000_000;
const WON_100M = 100_000_000;
const SIDE_BUY = 1;
const SIDE_SELL = -1;
const VENUE_KRX = 1;
const VENUE_NXT = 2;

const LIVE_TRADES_VIEW: TradesReplayView = { kind: "live" };

interface TradesDayIndex {
  readonly lastSecondOfDay: number;
  readonly krxVol: Float64Array;
  readonly krxBuy: Float64Array;
  readonly krxSell: Float64Array;
  readonly nxtVol: Float64Array;
  readonly nxtBuy: Float64Array;
  readonly nxtSell: Float64Array;
  readonly krxIndices: Int32Array | null;
  readonly nxtIndices: Int32Array;
  readonly won30mIndices: Int32Array;
  readonly won100mIndices: Int32Array;
  readonly sortedGapsDesc: readonly (readonly [UnixSeconds, UnixSeconds])[];
}

const tradesDayCache = new WeakMap<BookReplayTradesDay, TradesDayIndex>();

function buildTradesDayIndex(day: BookReplayTradesDay): TradesDayIndex {
  const trades = day.trades;
  const count = trades.length;
  const krxVol = new Float64Array(count);
  const krxBuy = new Float64Array(count);
  const krxSell = new Float64Array(count);
  const nxtVol = new Float64Array(count);
  const nxtBuy = new Float64Array(count);
  const nxtSell = new Float64Array(count);
  const nxtList: number[] = [];
  const won30mList: number[] = [];
  const won100mList: number[] = [];

  let kv = 0;
  let kb = 0;
  let ks = 0;
  let nv = 0;
  let nb = 0;
  let ns = 0;
  let lastSecondOfDay = -1;

  for (let i = 0; i < count; i++) {
    const [sec, price, quantity, sideCode, venueCode] = trades[i]!;
    if (sec > lastSecondOfDay) lastSecondOfDay = sec;
    if (venueCode === VENUE_NXT) {
      nv += quantity;
      if (sideCode === SIDE_BUY) nb += quantity;
      else if (sideCode === SIDE_SELL) ns += quantity;
      nxtList.push(i);
    } else {
      kv += quantity;
      if (sideCode === SIDE_BUY) kb += quantity;
      else if (sideCode === SIDE_SELL) ks += quantity;
    }
    krxVol[i] = kv;
    krxBuy[i] = kb;
    krxSell[i] = ks;
    nxtVol[i] = nv;
    nxtBuy[i] = nb;
    nxtSell[i] = ns;

    const value = price * quantity;
    if (value >= WON_30M) {
      won30mList.push(i);
      if (value >= WON_100M) won100mList.push(i);
    }
  }

  let krxIndices: Int32Array | null = null;
  if (nxtList.length > 0) {
    const krxList: number[] = [];
    for (let i = 0; i < count; i++) {
      if (trades[i]![4] !== VENUE_NXT) krxList.push(i);
    }
    krxIndices = Int32Array.from(krxList);
  }

  const sortedGapsDesc = day.gaps.length <= 1 ? day.gaps : [...day.gaps].sort((a, b) => b[0] - a[0]);

  return {
    lastSecondOfDay,
    krxVol,
    krxBuy,
    krxSell,
    nxtVol,
    nxtBuy,
    nxtSell,
    krxIndices,
    nxtIndices: Int32Array.from(nxtList),
    won30mIndices: Int32Array.from(won30mList),
    won100mIndices: Int32Array.from(won100mList),
    sortedGapsDesc,
  };
}

function tradesDayIndexOf(day: BookReplayTradesDay): TradesDayIndex {
  let index = tradesDayCache.get(day);
  if (index === undefined) {
    index = buildTradesDayIndex(day);
    tradesDayCache.set(day, index);
  }
  return index;
}

export function countTradesAtOrBeforeSecond(trades: readonly BookReplayTradeTuple[], untilSec: number): number {
  let lo = 0;
  let hi = trades.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (trades[mid]![0] <= untilSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundInt32(indices: Int32Array, maxTradeIndex: number): number {
  let lo = 0;
  let hi = indices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (indices[mid]! <= maxTradeIndex) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface CumulativeTrades {
  readonly volume: number;
  readonly buy: number;
  readonly sell: number;
}

const NO_CUMULATIVE_TRADES: CumulativeTrades = { volume: 0, buy: 0, sell: 0 };

function cumulativeTrades(index: TradesDayIndex, endCount: number, venue: Venue): CumulativeTrades {
  if (endCount === 0) return NO_CUMULATIVE_TRADES;
  const pos = endCount - 1;
  const krx = { volume: index.krxVol[pos]!, buy: index.krxBuy[pos]!, sell: index.krxSell[pos]! };
  if (venue === "krx") return krx;
  const nxt = { volume: index.nxtVol[pos]!, buy: index.nxtBuy[pos]!, sell: index.nxtSell[pos]! };
  if (venue === "nxt") return nxt;
  return { volume: krx.volume + nxt.volume, buy: krx.buy + nxt.buy, sell: krx.sell + nxt.sell };
}

function strengthOf({ buy, sell }: CumulativeTrades): number | null {
  if (sell > 0) return Math.min((buy / sell) * 100, MAX_TRADE_STRENGTH);
  return buy > 0 ? MAX_TRADE_STRENGTH : null;
}

function strengthTrendUntil(trades: readonly BookReplayTradeTuple[], index: TradesDayIndex, endCount: number, venue: Venue): readonly StrengthPoint[] {
  if (endCount === 0) return [];
  const from = trades[0]![0];
  const to = trades[endCount - 1]![0];
  const step = Math.max(1, (to - from) / STRENGTH_TREND_STEPS);
  const trend: StrengthPoint[] = [];
  const pushAt = (second: number) => {
    const value = strengthOf(cumulativeTrades(index, countTradesAtOrBeforeSecond(trades, second), venue));
    if (value !== null) trend.push({ second, value });
  };
  for (let second = from + step; second < to; second += step) pushAt(Math.floor(second));
  pushAt(to);
  return trend;
}

export function resolveReplayTradeVenue(requested: Venue, data: Pick<BookReplayTradesDay, "nxtEnabled" | "venueScope">): Venue {
  if (data.venueScope === "krx_archive") return "krx";
  if (requested === "nxt" && !data.nxtEnabled) return "combined";
  return requested;
}

function decodeSide(code: number): TradeSide {
  if (code === SIDE_BUY) return "buy";
  if (code === SIDE_SELL) return "sell";
  return "none";
}

function decodeVenue(code: number): Venue | null {
  if (code === VENUE_KRX) return "krx";
  if (code === VENUE_NXT) return "nxt";
  return null;
}

function matchesVenue(venueCode: number, venue: Venue): boolean {
  if (venue === "combined") return true;
  if (venue === "krx") return venueCode !== VENUE_NXT;
  return venueCode === VENUE_NXT;
}

function scanFilteredTrades(
  trades: readonly BookReplayTradeTuple[],
  startDesc: number,
  endDesc: number,
  indexAt: (pos: number) => number,
  venue: Venue,
  minWon: number,
): number[] {
  const picked: number[] = [];
  for (let pos = startDesc; pos >= endDesc; pos--) {
    const i = indexAt(pos);
    const [, price, quantity, , venueCode] = trades[i]!;
    if (!matchesVenue(venueCode, venue)) continue;
    if (minWon > 0 && price * quantity < minWon) continue;
    picked.push(i);
    if (picked.length >= MAX_REPLAY_TRADES) break;
  }
  return picked;
}

function collectPickedIndices(
  trades: readonly BookReplayTradeTuple[],
  index: TradesDayIndex,
  endCount: number,
  venue: Venue,
  minWon: number,
): number[] {
  if (endCount === 0) return [];
  const maxIdx = endCount - 1;

  let candidateIndices: Int32Array | null = null;
  if (minWon >= WON_100M) candidateIndices = index.won100mIndices;
  else if (minWon >= WON_30M) candidateIndices = index.won30mIndices;
  else if (venue === "nxt") candidateIndices = index.nxtIndices;
  else if (venue === "krx" && index.krxIndices !== null) candidateIndices = index.krxIndices;

  if (candidateIndices !== null) {
    const pos = upperBoundInt32(candidateIndices, maxIdx);
    return scanFilteredTrades(trades, pos - 1, 0, (k) => candidateIndices[k]!, venue, minWon);
  }
  return scanFilteredTrades(trades, maxIdx, 0, (i) => i, venue, minWon);
}

function toTradeRow(tuple: BookReplayTradeTuple, rowIndex: number): TradeRow {
  return {
    kind: "trade",
    key: `rt-${rowIndex}-${tuple[0]}-${tuple[1]}-${tuple[2]}`,
    origin: "history",
    secondOfDay: tuple[0],
    price: tuple[1],
    quantity: tuple[2],
    side: decodeSide(tuple[3]),
    venue: decodeVenue(tuple[4]),
    receivedAt: 0,
  };
}

function buildReplayEntries(
  trades: readonly BookReplayTradeTuple[],
  picked: readonly number[],
  sortedGapsDesc: readonly (readonly [UnixSeconds, UnixSeconds])[],
  date: string,
  at: UnixSeconds,
): readonly TapeEntry[] {
  if (picked.length === 0) return [];
  const { start: dayStart } = kstDayBounds(date);
  const newestTs = dayStart + trades[picked[0]!]![0];
  const oldestTs = dayStart + trades[picked[picked.length - 1]!]![0];

  const entries: TapeEntry[] = [];
  let gapCursor = 0;
  let relevantGapIndex = 0;

  const pushGapsDownTo = (cutoffTs: UnixSeconds) => {
    while (gapCursor < sortedGapsDesc.length) {
      const [fromSec, toSec] = sortedGapsDesc[gapCursor]!;
      if (fromSec > at || toSec < oldestTs) {
        gapCursor += 1;
        continue;
      }
      if (fromSec >= cutoffTs) {
        const gapRow: GapRow = {
          kind: "gap",
          key: `rg-${relevantGapIndex}-${fromSec}-${toSec}`,
          fromSecond: secondOfDay(fromSec),
          toSecond: secondOfDay(toSec),
        };
        entries.push(gapRow);
        relevantGapIndex += 1;
        gapCursor += 1;
        continue;
      }
      break;
    }
  };

  pushGapsDownTo(newestTs);

  for (let i = 0; i < picked.length; i++) {
    entries.push(toTradeRow(trades[picked[i]!]!, i));
    if (i + 1 >= picked.length) continue;
    pushGapsDownTo(dayStart + trades[picked[i + 1]!]![0]);
  }

  return entries;
}

export function todayTradesRefreshDelayMs(
  day: BookReplayTradesDay,
  bar: BarInterval,
  now: UnixSeconds,
  secondOfDayCutoff: number,
  at: UnixSeconds,
  updatedAtMs: number,
  nowMs: number,
  intervalMs: number,
): number | null {
  if (now < bar.end) return null;
  if (kstDateOf(bar.end - 1) !== kstDateOf(now)) return null;
  const lastSecond = tradesDayIndexOf(day).lastSecondOfDay;
  const needsRefresh =
    day.coverage !== "collected" ||
    lastSecond < secondOfDayCutoff ||
    gapContaining(day.gaps, at) !== null;
  if (!needsRefresh) return null;
  return remainingRefreshDelayMs(updatedAtMs, nowMs, intervalMs);
}

export function projectTradesReplay(
  cursor: WorkspaceReplayCursor,
  query: TradesReplayQueryState,
  requestedVenue: Venue,
  minWon: number,
  availableDays?: readonly string[],
): TradesReplayView {
  if (cursor.kind === "live") return LIVE_TRADES_VIEW;
  if (cursor.kind === "in_progress") return { kind: "none", reason: REPLAY_REASON.inProgress };

  const { data } = query;
  if (data === undefined) {
    return { kind: "none", reason: query.isError ? REPLAY_REASON.failed : REPLAY_REASON.tradesLoading };
  }
  if (data.coverage === "day_not_collected" || data.coverage === "symbol_not_collected") {
    return {
      kind: "none",
      ...resolveHistoryEdgeNotice({
        requestedDate: cursor.date,
        availableDays,
        absence: data.coverage,
        today: cursor.today,
      }),
    };
  }
  if (gapContaining(data.gaps, cursor.at) !== null) return { kind: "none", reason: REPLAY_REASON.gap };

  const venue = resolveReplayTradeVenue(requestedVenue, data);
  const index = tradesDayIndexOf(data);
  const endCount = countTradesAtOrBeforeSecond(data.trades, cursor.secondOfDay);

  const cumulative = cumulativeTrades(index, endCount, venue);
  const picked = collectPickedIndices(data.trades, index, endCount, venue, minWon);
  const entries = buildReplayEntries(data.trades, picked, index.sortedGapsDesc, cursor.date, cursor.at);

  return {
    kind: "past",
    at: cursor.at,
    venue,
    venueScope: data.venueScope,
    previousClose: data.previousClose ?? null,
    cumVolume: cumulative.volume,
    strength: strengthOf(cumulative),
    strengthTrend: strengthTrendUntil(data.trades, index, endCount, venue),
    entries,
  };
}
