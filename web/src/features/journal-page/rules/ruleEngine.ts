import { knowsPattern, matchesPattern, type PatternIndex } from "../journalPatternConditions";
import { parseDayUtcMs, tradePnl } from "../journalEngine";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { isOnlyHours, isSellRule, type RuleSpec } from "./ruleModel";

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
  readonly held: readonly JournalTrade[];
}

export interface RuleExit {
  readonly rule: "stop" | "take" | "hold";
  readonly value: number;
  readonly price: number;
}

export type UnjudgedReason = Exclude<TradeBars["kind"], "loaded"> | "unmeasured";

export interface SimulatedTrade {
  readonly trade: JournalTrade;
  readonly pnl: number;
  readonly skipped: boolean;
  readonly changed: boolean;
  readonly reduced: boolean;
  readonly exit: RuleExit | null;
  readonly unjudged: UnjudgedReason | null;
}

export interface Simulation {
  readonly trades: readonly SimulatedTrade[];
  readonly total: number;
  readonly changedCount: number;
  readonly missingCount: number;
  readonly cappedCount: number;
  readonly failedCount: number;
  readonly pendingCount: number;
  readonly unmeasuredCount: number;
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
  readonly exit: RuleExit | null;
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
const RISE_MINUTES = 5;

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

const STYLE_WHEN = [null, "up", "down"] as const;

function positionOf(trade: JournalTrade, rules: readonly RuleSpec[]): Position {
  const added = STYLE_WHEN[trade.styleIdx];
  const reduce = added !== null && rules.some((rule) => rule.kind === "add" && (rule.when === "all" || rule.when === added));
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
    exit: null,
  };
}

const stampCache = new WeakMap<readonly JournalBar[], Float64Array>();

export function barStamps(bars: readonly JournalBar[]): Float64Array {
  const held = stampCache.get(bars);
  if (held !== undefined) return held;
  const stamps = Float64Array.from(bars, (bar) => minuteStamp(bar.day, bar.minutes));
  stampCache.set(bars, stamps);
  return stamps;
}

function lastBarUntil(stamps: Float64Array, at: number): number {
  let lo = 0;
  let hi = stamps.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (stamps[mid]! <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function barIndexAt(bars: readonly JournalBar[], fill: JournalFill): number {
  const at = minuteStamp(fill.day, fill.minutes);
  const stamps = barStamps(bars);
  const found = lastBarUntil(stamps, at);
  const bar = bars[found];
  if (bar === undefined || at - stamps[found]! > BAR_MATCH_MINUTES) return -1;
  const matches = fill.price >= bar.l * (1 - PRICE_MATCH_TOLERANCE) && fill.price <= bar.h * (1 + PRICE_MATCH_TOLERANCE);
  return matches ? found : -1;
}

export function entryBar(bars: readonly JournalBar[], trade: JournalTrade): { readonly fill: JournalFill; readonly index: number } | null {
  const fill = [...trade.buys].sort(byTime)[0];
  if (fill === undefined) return null;
  const index = barIndexAt(bars, fill);
  return index < 0 ? null : { fill, index };
}

export function riseBeforeEntry(bars: readonly JournalBar[], trade: JournalTrade): number | null {
  const entry = entryBar(bars, trade);
  if (entry === null) return null;
  const stamps = barStamps(bars);
  const before = lastBarUntil(stamps, minuteStamp(entry.fill.day, entry.fill.minutes) - RISE_MINUTES);
  if (bars[before]?.day === entry.fill.day) return (entry.fill.price / bars[before]!.c - 1) * 100;
  const opening = bars[before + 1]!;
  return (entry.fill.price / opening.o - 1) * 100;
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
  const stamps = barStamps(bars);
  const entry = position.buys[0]!;
  const entryStamp = minuteStamp(entry.day, entry.minutes);
  const holding = holdingOf(trade, afterCost);
  let nextBuy = 0;
  let nextSell = 0;
  for (let index = entryIndex; index < exitIndex; index += 1) {
    const bar = bars[index]!;
    const stamp = stamps[index]!;
    const due = (fill: JournalFill) => minuteStamp(fill.day, fill.minutes) <= stamp;
    const buysNow: JournalFill[] = [];
    while (nextBuy < position.buys.length && due(position.buys[nextBuy]!)) buysNow.push(position.buys[nextBuy++]!);
    const sellsNow: Position["sells"][number][] = [];
    while (nextSell < position.sells.length && due(position.sells[nextSell]!.fill)) sellsNow.push(position.sells[nextSell++]!);
    const exitAll = (exit: RuleExit): SellOutcome => {
      holding.sell(bar.day, bar.minutes, exit.price, holding.qty);
      return { pnl: realisedTotal(holding.realised), realised: holding.realised, exit };
    };
    if (index > entryIndex && holding.qty > EMPTY_QTY) {
      if (limits.holdMinutes !== null && stamp - entryStamp >= limits.holdMinutes) {
        return exitAll({ rule: "hold", value: limits.holdMinutes, price: bar.o });
      }
      const known = buysNow.length > 0 ? [bar.o] : [bar.o, ...sellsNow.map((sell) => sell.fill.price)];
      const exit = triggeredExit(known, bar.o, holding.average, limits);
      if (exit !== null) return exitAll(exit);
    }
    for (const fill of buysNow) holding.buy(fill);
    for (const sell of sellsNow) holding.sell(sell.fill.day, sell.fill.minutes, sell.fill.price, sell.qty);
    if (holding.qty > EMPTY_QTY) {
      const bought = buysNow.length > 0;
      const exit = triggeredExit(bought ? [bar.c] : [bar.h, bar.l], bought ? bar.c : bar.o, holding.average, limits);
      if (exit !== null) return exitAll(exit);
    }
  }
  return positionOutcome(trade, position, afterCost);
}

function triggeredExit(seen: readonly number[], reachedFrom: number, average: number, { stop, take }: SellLimits): RuleExit | null {
  if (stop !== null) {
    const level = average * (1 - stop / 100);
    if (Math.min(...seen) <= level) return { rule: "stop", value: stop, price: Math.min(reachedFrom, level) };
  }
  if (take !== null) {
    const level = average * (1 + take / 100);
    if (Math.max(...seen) >= level) return { rule: "take", value: take, price: Math.max(reachedFrom, level) };
  }
  return null;
}

const isWithin = (rule: RuleSpec, trade: JournalTrade): boolean => rule.kind === "hours" && trade.entryMin >= rule.from && trade.entryMin < rule.to;

function skips(rule: RuleSpec, trade: JournalTrade, context: SimulationContext): boolean {
  switch (rule.kind) {
    case "hours":
      return rule.mode === "never" && isWithin(rule, trade);
    case "tags":
      return rule.tags.length > 0 && context.tagsOf(trade).some((tag) => rule.tags.includes(tag));
    case "symbols":
      return rule.codes.includes(trade.code);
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
  const chaseLimit = smallest(rules.flatMap((rule) => (rule.kind === "chase" ? [rule.percent] : [])));
  const restMinutes = Math.max(0, ...rules.flatMap((rule) => (rule.kind === "cool" ? [rule.minutes] : [])));
  const onlyHours = rules.filter(isOnlyHours);
  const skipsAny = (trade: JournalTrade): boolean =>
    rules.some((rule) => skips(rule, trade, context)) || (onlyHours.length > 0 && !onlyHours.some((rule) => isWithin(rule, trade)));
  const heldBuys = countLimit === null ? [] : context.held.filter((trade) => !skipsAny(trade));
  const results: SimulatedTrade[] = [];
  const lostAt: { readonly day: string; readonly minutes: number }[] = [];
  const boughtByDay = new Map<string, number>();
  const realisedByDay = new Map<string, Realised[]>();

  for (const trade of ordered) {
    const bought = boughtByDay.get(trade.entryDay) ?? 0;
    const heldBefore = heldBuys.filter((held) => held.entryDay === trade.entryDay && held.entryOrd <= trade.entryOrd).length;
    const lost = lossLimit === null
      ? 0
      : (realisedByDay.get(trade.entryDay) ?? []).reduce((sum, item) => (item.minutes <= trade.entryMin ? sum + item.pnl : sum), 0);
    const skipped =
      skipsAny(trade)
      || (countLimit !== null && bought + heldBefore >= countLimit)
      || (lossLimit !== null && Math.round(lost) <= -lossLimit)
      || (restMinutes > 0 && lostAt.some(({ day, minutes }) => day === trade.entryDay && minutes <= trade.entryMin && trade.entryMin - minutes <= restMinutes));
    const loaded = !skipped && (sellRules || chaseLimit !== null) ? context.barsOf(trade) : null;
    const rise = chaseLimit !== null && loaded?.kind === "loaded" ? riseBeforeEntry(loaded.bars, trade) : null;
    if (skipped || (chaseLimit !== null && rise !== null && rise >= chaseLimit)) {
      results.push({ trade, pnl: 0, skipped: true, changed: true, reduced: false, exit: null, unjudged: null });
      continue;
    }
    const position = positionOf(trade, rules);
    const judged = sellRules && loaded?.kind === "loaded" ? sellRuleOutcome(trade, position, loaded.bars, limits, context.afterCost) : null;
    const outcome = judged ?? positionOutcome(trade, position, context.afterCost);
    const unknown = loaded !== null && ((chaseLimit !== null && rise === null) || (sellRules && judged === null));
    const barReason = !unknown ? null : loaded.kind === "loaded" ? "missing" : loaded.kind;
    const unmeasured = rules.some((rule) => rule.kind === "pattern" && !knowsPattern(trade.id, rule.key, context.patterns));
    boughtByDay.set(trade.entryDay, bought + 1);
    for (const item of outcome.realised) {
      const day = realisedByDay.get(item.day);
      if (day === undefined) realisedByDay.set(item.day, [item]);
      else day.push(item);
    }
    const closing = outcome.realised.at(-1);
    if (outcome.pnl < 0) lostAt.push(closing ?? { day: trade.exitDay, minutes: trade.exitMin });
    results.push({
      trade,
      pnl: outcome.pnl,
      skipped: false,
      changed: position.reduced || outcome.exit !== null,
      reduced: position.reduced,
      exit: outcome.exit,
      unjudged: barReason === "pending" ? barReason : unmeasured ? "unmeasured" : position.reduced ? null : barReason,
    });
  }
  const unjudgedCount = (reason: UnjudgedReason): number => results.filter(({ unjudged }) => unjudged === reason).length;

  return {
    trades: results,
    total: results.reduce((sum, result) => sum + result.pnl, 0),
    changedCount: results.filter((result) => result.changed).length,
    missingCount: unjudgedCount("missing"),
    cappedCount: unjudgedCount("capped"),
    failedCount: unjudgedCount("failed"),
    pendingCount: unjudgedCount("pending"),
    unmeasuredCount: unjudgedCount("unmeasured"),
  };
}
