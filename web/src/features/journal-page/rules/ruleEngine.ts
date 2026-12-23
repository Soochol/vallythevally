import { matchesPattern, type PatternIndex } from "../journalPatternConditions";
import { parseDayUtcMs, tradePnl } from "../journalEngine";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { isSellRule, type RuleSpec } from "./ruleModel";

export type TradeBars =
  | { readonly kind: "loaded"; readonly bars: readonly JournalBar[] }
  | { readonly kind: "missing" }
  | { readonly kind: "capped" }
  | { readonly kind: "failed" }
  | { readonly kind: "pending" };

export interface SimulationContext {
  readonly afterCost: boolean;
  readonly tagsOf: (trade: JournalTrade) => readonly string[];
  readonly patterns: PatternIndex;
  readonly barsOf: (trade: JournalTrade) => TradeBars;
}

export interface SimulatedTrade {
  readonly trade: JournalTrade;
  readonly pnl: number;
  readonly skipped: boolean;
  readonly changed: boolean;
}

export interface Simulation {
  readonly trades: readonly SimulatedTrade[];
  readonly total: number;
  readonly changedCount: number;
  readonly missingCount: number;
  readonly cappedCount: number;
  readonly failedCount: number;
  readonly pendingCount: number;
  readonly sellJudgedCount: number;
}

interface Position {
  readonly buys: readonly JournalFill[];
  readonly sells: readonly { readonly fill: JournalFill; readonly qty: number }[];
  readonly reduced: boolean;
}

interface Realised {
  readonly day: string;
  readonly minutes: number;
  readonly pnl: number;
}

interface SellOutcome {
  readonly pnl: number;
  readonly realised: readonly Realised[];
  readonly changed: boolean;
}

interface SellLimits {
  readonly stop: number | null;
  readonly take: number | null;
  readonly holdMinutes: number | null;
}

const MINUTES_PER_DAY = 24 * 60;
const PRICE_MATCH_TOLERANCE = 0.02;
const BAR_MATCH_MINUTES = 1;
const EMPTY_QTY = 1e-9;

export const minuteStamp = (day: string, minutes: number): number => (parseDayUtcMs(day) / 86_400_000) * MINUTES_PER_DAY + minutes;

function smallest(values: readonly number[]): number | null {
  return values.length === 0 ? null : Math.min(...values);
}

function sellLimitsOf(rules: readonly RuleSpec[]): SellLimits {
  return {
    stop: smallest(rules.flatMap((rule) => (rule.kind === "stop" ? [rule.percent] : []))),
    take: smallest(rules.flatMap((rule) => (rule.kind === "take" ? [rule.percent] : []))),
    holdMinutes: smallest(rules.flatMap((rule) => (rule.kind === "hold" ? [rule.minutes] : []))),
  };
}

const byTime = (a: JournalFill, b: JournalFill) => minuteStamp(a.day, a.minutes) - minuteStamp(b.day, b.minutes);

function positionOf(trade: JournalTrade, rules: readonly RuleSpec[]): Position {
  const reduce = rules.some((rule) => (rule.kind === "no_add_down" && trade.styleIdx === 2) || (rule.kind === "no_add_up" && trade.styleIdx === 1));
  const buys = [...trade.buys].sort(byTime);
  const sells = [...trade.sells].sort(byTime);
  const first = buys[0];
  if (!reduce || first === undefined) {
    return { buys, sells: sells.map((fill) => ({ fill, qty: fill.qty })), reduced: false };
  }
  const share = first.qty / trade.qty;
  return { buys: [first], sells: sells.map((fill) => ({ fill, qty: fill.qty * share })), reduced: true };
}

class Holding {
  qty = 0;
  private value = 0;
  readonly realised: Realised[] = [];

  constructor(private readonly costPerShare: number) {}

  get average(): number {
    return this.qty > EMPTY_QTY ? this.value / this.qty : 0;
  }

  buy(fill: JournalFill): void {
    this.qty += fill.qty;
    this.value += fill.price * fill.qty;
  }

  sell(day: string, minutes: number, price: number, qty: number): void {
    const average = this.average;
    this.realised.push({ day, minutes, pnl: (price - average - this.costPerShare) * qty });
    this.qty -= qty;
    this.value -= average * qty;
  }
}

const holdingOf = (trade: JournalTrade, afterCost: boolean): Holding =>
  new Holding(afterCost && trade.qty > 0 ? trade.cost / trade.qty : 0);

const realisedTotal = (realised: readonly Realised[]): number => Math.round(realised.reduce((sum, item) => sum + item.pnl, 0));

function positionOutcome(trade: JournalTrade, position: Position, afterCost: boolean): SellOutcome {
  const holding = holdingOf(trade, afterCost);
  const fills = [
    ...position.buys.map((fill) => ({ fill, qty: fill.qty })),
    ...position.sells,
  ].sort((a, b) => byTime(a.fill, b.fill) || (a.fill.side === b.fill.side ? 0 : a.fill.side === "buy" ? -1 : 1));
  for (const { fill, qty } of fills) {
    if (fill.side === "buy") holding.buy(fill);
    else holding.sell(fill.day, fill.minutes, fill.price, qty);
  }
  return {
    pnl: position.reduced ? realisedTotal(holding.realised) : tradePnl(trade, afterCost),
    realised: holding.realised,
    changed: position.reduced,
  };
}

function barIndexAt(bars: readonly JournalBar[], fill: JournalFill): number {
  const at = minuteStamp(fill.day, fill.minutes);
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (minuteStamp(bars[mid]!.day, bars[mid]!.minutes) <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const bar = bars[found];
  if (bar === undefined || at - minuteStamp(bar.day, bar.minutes) > BAR_MATCH_MINUTES) return -1;
  const matches = fill.price >= bar.l * (1 - PRICE_MATCH_TOLERANCE) && fill.price <= bar.h * (1 + PRICE_MATCH_TOLERANCE);
  return matches ? found : -1;
}

export function holdingBarRange(bars: readonly JournalBar[], trade: JournalTrade): readonly [number, number] | null {
  const buys = [...trade.buys].sort(byTime);
  const sells = [...trade.sells].sort(byTime);
  const first = buys[0];
  const last = sells[sells.length - 1];
  if (first === undefined || last === undefined) return null;
  const from = barIndexAt(bars, first);
  const to = barIndexAt(bars, last);
  return from < 0 || to < 0 || to < from ? null : [from, to];
}

function sellRuleOutcome(
  trade: JournalTrade,
  position: Position,
  bars: readonly JournalBar[],
  limits: SellLimits,
  afterCost: boolean,
): SellOutcome | null {
  const range = holdingBarRange(bars, trade);
  if (range === null) return null;
  const [entryIndex, exitIndex] = range;
  if (entryIndex === exitIndex) return positionOutcome(trade, position, afterCost);
  const entry = position.buys[0]!;
  const entryStamp = minuteStamp(entry.day, entry.minutes);
  const holding = holdingOf(trade, afterCost);
  let nextBuy = 0;
  let nextSell = 0;
  for (let index = entryIndex; index <= exitIndex; index += 1) {
    const bar = bars[index]!;
    const stamp = minuteStamp(bar.day, bar.minutes);
    const isLast = index === exitIndex;
    const due = (fill: JournalFill) => isLast || minuteStamp(fill.day, fill.minutes) <= stamp;
    const buysNow: JournalFill[] = [];
    while (nextBuy < position.buys.length && due(position.buys[nextBuy]!)) buysNow.push(position.buys[nextBuy++]!);
    const sellsNow: Position["sells"][number][] = [];
    while (nextSell < position.sells.length && due(position.sells[nextSell]!.fill)) sellsNow.push(position.sells[nextSell++]!);
    const exitAll = (price: number): SellOutcome => {
      holding.sell(bar.day, bar.minutes, price, holding.qty);
      return { pnl: realisedTotal(holding.realised), realised: holding.realised, changed: true };
    };
    if (index > entryIndex && holding.qty > EMPTY_QTY) {
      if (limits.holdMinutes !== null && stamp - entryStamp >= limits.holdMinutes) return exitAll(bar.o);
      const known = buysNow.length > 0 ? [bar.o] : [bar.o, ...sellsNow.map((sell) => sell.fill.price)];
      const price = triggerPrice(known, bar.o, holding.average, limits);
      if (price !== null) return exitAll(price);
    }
    for (const fill of buysNow) holding.buy(fill);
    for (const sell of sellsNow) holding.sell(sell.fill.day, sell.fill.minutes, sell.fill.price, sell.qty);
    if (!isLast && holding.qty > EMPTY_QTY) {
      const bought = buysNow.length > 0;
      const price = triggerPrice(bought ? [bar.c] : [bar.h, bar.l], bought ? bar.c : bar.o, holding.average, limits);
      if (price !== null) return exitAll(price);
    }
  }
  return positionOutcome(trade, position, afterCost);
}

function triggerPrice(seen: readonly number[], reachedFrom: number, average: number, { stop, take }: SellLimits): number | null {
  if (stop !== null) {
    const level = average * (1 - stop / 100);
    if (Math.min(...seen) <= level) return Math.min(reachedFrom, level);
  }
  if (take !== null) {
    const level = average * (1 + take / 100);
    if (Math.max(...seen) >= level) return Math.max(reachedFrom, level);
  }
  return null;
}

function skips(rule: RuleSpec, trade: JournalTrade, context: SimulationContext): boolean {
  switch (rule.kind) {
    case "time": {
      const bought = trade.buys[0]?.minutes ?? trade.entryMin;
      return rule.side === "after" ? bought >= rule.minute : bought < rule.minute;
    }
    case "tag":
      return context.tagsOf(trade).includes(rule.tag);
    case "symbol":
      return trade.code === rule.code;
    case "slot":
      return trade.entrySlot === rule.slot;
    case "pattern":
      return matchesPattern(trade.id, rule.key, context.patterns);
    default:
      return false;
  }
}

export function simulateRules(trades: readonly JournalTrade[], rules: readonly RuleSpec[], context: SimulationContext): Simulation {
  const ordered = [...trades].sort((a, b) => a.entryOrd - b.entryOrd || a.exitOrd - b.exitOrd || a.id.localeCompare(b.id));
  const limits = sellLimitsOf(rules);
  const sellRules = rules.some(isSellRule);
  const countLimit = smallest(rules.flatMap((rule) => (rule.kind === "daily_count" ? [rule.count] : [])));
  const lossLimit = smallest(rules.flatMap((rule) => (rule.kind === "daily_loss" ? [rule.manwon * 10_000] : [])));
  const results: SimulatedTrade[] = [];
  const boughtByDay = new Map<string, number>();
  const realisedByDay = new Map<string, Realised[]>();
  const unjudged = { missing: 0, capped: 0, failed: 0, pending: 0 };
  let sellJudgedCount = 0;

  for (const trade of ordered) {
    const bought = boughtByDay.get(trade.entryDay) ?? 0;
    const lost = lossLimit === null
      ? 0
      : (realisedByDay.get(trade.entryDay) ?? []).reduce((sum, item) => (item.minutes <= trade.entryMin ? sum + item.pnl : sum), 0);
    const skipped =
      rules.some((rule) => skips(rule, trade, context))
      || (countLimit !== null && bought >= countLimit)
      || (lossLimit !== null && Math.round(lost) <= -lossLimit);
    if (skipped) {
      results.push({ trade, pnl: 0, skipped: true, changed: true });
      continue;
    }
    const position = positionOf(trade, rules);
    let outcome = positionOutcome(trade, position, context.afterCost);
    if (sellRules) {
      const loaded = context.barsOf(trade);
      const judged = loaded.kind === "loaded" ? sellRuleOutcome(trade, position, loaded.bars, limits, context.afterCost) : null;
      if (judged !== null) {
        sellJudgedCount += 1;
        outcome = judged;
      } else {
        const reason = loaded.kind === "loaded" ? "missing" : loaded.kind;
        if (reason === "pending" || !position.reduced) unjudged[reason] += 1;
      }
    }
    boughtByDay.set(trade.entryDay, bought + 1);
    for (const item of outcome.realised) {
      const day = realisedByDay.get(item.day);
      if (day === undefined) realisedByDay.set(item.day, [item]);
      else day.push(item);
    }
    results.push({ trade, pnl: outcome.pnl, skipped: false, changed: outcome.changed });
  }

  return {
    trades: results,
    total: results.reduce((sum, result) => sum + result.pnl, 0),
    changedCount: results.filter((result) => result.changed).length,
    missingCount: unjudged.missing,
    cappedCount: unjudged.capped,
    failedCount: unjudged.failed,
    pendingCount: unjudged.pending,
    sellJudgedCount,
  };
}
