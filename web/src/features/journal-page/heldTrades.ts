import type { TradingBalance } from "../../api/generated/TradingBalance";
import { addDays } from "../../journal/historyPlan";
import { type TradingCalendar, tradingDaysBetween } from "../../lib/tradingCalendar";
import { FEE_RATE, matchFills, matchTradeFilter, parseDayUtcMs, sellTaxRateOn, slotIdxOf, tradePnl, type OpenLot, type OpenPosition } from "./journalEngine";
import type { PatternIndex } from "./journalPatternConditions";
import { fillRuns, joined } from "./fillRuns";
import type { JournalFill, JournalFilters, JournalNote, JournalTrade, StoredDayExecutions } from "./journalTypes";

export interface HeldInPeriod {
  readonly period: readonly JournalTrade[];
  readonly filtered: readonly JournalTrade[];
  readonly visible: readonly JournalTrade[];
  readonly notice: string | null;
}

export const NO_HELD: HeldInPeriod = { period: [], filtered: [], visible: [], notice: null };

export interface HoldingNow {
  readonly quantity: number;
  readonly price: number;
}

export function holdingsNow(balance: TradingBalance | null): ReadonlyMap<string, HoldingNow> {
  const out = new Map<string, HoldingNow>();
  for (const { code, quantity, currentPrice } of [...(balance?.holdings ?? []), ...(balance?.creditHoldings ?? [])]) {
    if (quantity > 0) out.set(code, { quantity: quantity + (out.get(code)?.quantity ?? 0), price: currentPrice });
  }
  return out;
}

export function runUpToToday(history: readonly StoredDayExecutions[], received: ReadonlySet<string>, today: string): readonly StoredDayExecutions[] {
  const run = fillRuns(history, received).at(-1);
  const last = run?.at(-1);
  return run !== undefined && last !== undefined && joined(last.day, addDays(today, 1), received) ? run : [];
}

function latestLots(lots: readonly OpenLot[], quantity: number): readonly OpenLot[] {
  const kept: OpenLot[] = [];
  let left = quantity;
  for (const lot of [...lots].reverse()) {
    if (left <= 0) break;
    const qty = Math.min(left, lot.fill.qty);
    kept.unshift({ ...lot, fill: { ...lot.fill, qty } });
    left -= qty;
  }
  return kept;
}

function buysOf(lots: readonly OpenLot[]): readonly JournalFill[] {
  const buys: JournalFill[] = [];
  for (const { fill } of lots) {
    const last = buys.at(-1);
    if (last !== undefined && last.day === fill.day && last.orderNo === fill.orderNo) {
      const qty = last.qty + fill.qty;
      buys[buys.length - 1] = { ...last, qty, price: (last.price * last.qty + fill.price * fill.qty) / qty };
    } else buys.push(fill);
  }
  return buys;
}

const heldId = (code: string, order: { readonly day: string; readonly orderNo: string }): string => `${code}:${order.day}:${order.orderNo}:held`;

export const isHeldId = (id: string): boolean => id.endsWith(":held");

export function soldAfterHeld(id: string, trades: readonly JournalTrade[]): JournalTrade | undefined {
  return trades.find((trade) => trade.held === undefined && trade.buys.some((buy) => heldId(trade.code, buy) === id));
}

export function gapToToday(
  history: readonly StoredDayExecutions[],
  received: ReadonlySet<string>,
  viewed: readonly [string, string] | null,
  holdings: ReadonlyMap<string, HoldingNow>,
  today: string,
  calendar: TradingCalendar,
): readonly [string, string] | null {
  if (viewed === null || viewed[1] >= today) return null;
  const run = fillRuns(history, received).filter((days) => days.some(({ day }) => day >= viewed[0] && day <= viewed[1])).at(-1);
  if (run === undefined || joined(run.at(-1)!.day, addDays(today, 1), received)) return null;
  return matchFills(run, calendar).open.some(({ code }) => holdings.has(code)) ? [addDays(viewed[1], 1), today] : null;
}

const ordinalOf = (fill: JournalFill): number => Math.floor(parseDayUtcMs(fill.day) / 864e5) * 1440 + fill.minutes;

const present = (value: number | null): value is number => value !== null;

function heldTradeOf(position: OpenPosition, holding: HoldingNow, today: string, calendar: TradingCalendar): JournalTrade | null {
  const lots = latestLots(position.lots, holding.quantity);
  const buys = buysOf(lots);
  const first = buys[0];
  const last = buys.at(-1);
  if (first === undefined || last === undefined) return null;
  const { price } = holding;
  const qty = buys.reduce((sum, fill) => sum + fill.qty, 0);
  const buyAmt = Math.round(buys.reduce((sum, fill) => sum + fill.price * fill.qty, 0));
  const value = price * qty;
  const fee = Math.floor((buyAmt + value) * FEE_RATE);
  const tax = Math.floor(value * sellTaxRateOn(today));
  const gross = value - buyAmt;
  const avgBuy = buyAmt / qty;
  const highs = lots.map((lot) => lot.mfePct).filter(present);
  const lows = lots.map((lot) => lot.maePct).filter(present);
  const entrySlot = slotIdxOf(first.minutes, position.venue);
  return {
    id: heldId(position.code, position.orders[0] ?? first),
    code: position.code,
    name: position.name,
    venue: position.venue,
    entryDay: first.day,
    exitDay: last.day,
    entryMin: first.minutes,
    exitMin: last.minutes,
    entryOrd: ordinalOf(first),
    exitOrd: ordinalOf(last),
    swing: false,
    holdDays: tradingDaysBetween(first.day, today, calendar),
    holdMin: 0,
    holdBucket: 0,
    buys,
    sells: [],
    qty,
    buyAmt,
    sellAmt: value,
    fee,
    tax,
    cost: fee + tax,
    costEstimated: true,
    gross,
    net: gross - fee - tax,
    avgBuy,
    avgSell: price,
    afterBuy: highs.length > 0 && lows.length > 0 ? { low: Math.min(...lows), high: Math.max(...highs) } : null,
    exitRet: (price / avgBuy - 1) * 100,
    styleIdx: buys.length <= 1 ? 0 : buys[1]!.price >= first.price ? 1 : 2,
    entrySlot,
    exitSlot: entrySlot,
    pairIdx: -1,
    defaultTags: entrySlot === 6 ? ["종가베팅"] : [],
    defaultMemo: "",
    demoSeed: null,
    held: { price, orders: position.orders },
  };
}

export function heldTrades(open: readonly OpenPosition[], holdings: ReadonlyMap<string, HoldingNow>, today: string, calendar: TradingCalendar): readonly JournalTrade[] {
  return open.flatMap((position) => {
    const holding = holdings.get(position.code);
    return holding === undefined ? [] : (heldTradeOf(position, holding, today, calendar) ?? []);
  });
}

export function matchesHeldFilter(
  trade: JournalTrade,
  filters: JournalFilters,
  notes: Record<string, JournalNote>,
  afterCost: boolean,
  patterns: PatternIndex,
): boolean {
  if (filters.pair !== null || filters.matrixCell !== null || filters.hold !== null || filters.ret !== null || filters.broken !== null) return false;
  return matchTradeFilter(trade, filters, notes, afterCost, patterns);
}

export const heldPnl = (trades: readonly JournalTrade[], afterCost: boolean): number => trades.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0);

export function soldAlongside(held: JournalTrade, trades: readonly JournalTrade[]): number {
  const orders = new Set(held.held?.orders.map(({ day, orderNo }) => `${day}|${orderNo}`));
  return trades
    .filter((trade) => trade.code === held.code)
    .flatMap((trade) => trade.buys)
    .reduce((sum, buy) => sum + (orders.has(`${buy.day}|${buy.orderNo}`) ? buy.qty : 0), 0);
}

export function withHeldNotes(notes: Record<string, JournalNote>, trades: readonly JournalTrade[]): Record<string, JournalNote> {
  const out = { ...notes };
  for (const trade of trades) {
    if (out[trade.id] !== undefined) continue;
    const written = trade.buys.map((buy) => notes[heldId(trade.code, buy)]).find((note) => note !== undefined);
    if (written !== undefined) out[trade.id] = written;
  }
  return out;
}

export function latestTradedDay(days: readonly string[], today: string, lookbackDays: number): string | null {
  const from = addDays(today, -lookbackDays);
  return days.filter((day) => day >= from && day <= today).sort().at(-1) ?? null;
}

export interface OpeningDay {
  readonly day: string;
  readonly final: boolean;
}

export function openingDay(latest: string | null, received: ReadonlySet<string>, today: string, settled: boolean): OpeningDay | null {
  if (latest !== null && joined(latest, addDays(today, 1), received)) return { day: latest, final: true };
  if (settled) return { day: latest ?? today, final: true };
  return latest !== null && joined(latest, today, received) ? { day: latest, final: false } : null;
}
