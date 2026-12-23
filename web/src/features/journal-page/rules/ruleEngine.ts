import { matchesPattern, type PatternIndex } from "../journalPatternConditions";
import { parseDayUtcMs, tradePnl } from "../journalEngine";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { isSellRule, type RuleSpec } from "./ruleModel";

export type TradeBars =
  | { readonly kind: "loaded"; readonly bars: readonly JournalBar[] }
  | { readonly kind: "missing" }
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
  readonly pendingCount: number;
  readonly sellJudgedCount: number;
}

interface Position {
  readonly buys: readonly JournalFill[];
  readonly sells: readonly { readonly fill: JournalFill; readonly qty: number }[];
  readonly qty: number;
  readonly reduced: boolean;
}

interface Exit {
  readonly day: string;
  readonly minutes: number;
}

interface SellOutcome {
  readonly pnl: number;
  readonly exit: Exit;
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
    return { buys, sells: sells.map((fill) => ({ fill, qty: fill.qty })), qty: trade.qty, reduced: false };
  }
  const share = first.qty / trade.qty;
  return { buys: [first], sells: sells.map((fill) => ({ fill, qty: fill.qty * share })), qty: first.qty, reduced: true };
}

function pnlOf(trade: JournalTrade, boughtQty: number, boughtValue: number, soldValue: number, afterCost: boolean): number {
  const cost = afterCost && trade.qty > 0 ? (trade.cost * boughtQty) / trade.qty : 0;
  return Math.round(soldValue - boughtValue - cost);
}

function positionOutcome(trade: JournalTrade, position: Position, afterCost: boolean): SellOutcome {
  const last = position.sells[position.sells.length - 1]?.fill;
  const exit = { day: last?.day ?? trade.exitDay, minutes: last?.minutes ?? trade.exitMin };
  if (!position.reduced) return { pnl: tradePnl(trade, afterCost), exit, changed: false };
  const boughtValue = position.buys.reduce((sum, fill) => sum + fill.price * fill.qty, 0);
  const soldValue = position.sells.reduce((sum, sell) => sum + sell.fill.price * sell.qty, 0);
  return { pnl: pnlOf(trade, position.qty, boughtValue, soldValue, afterCost), exit, changed: true };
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
  const entry = position.buys[0]!;
  const entryStamp = minuteStamp(entry.day, entry.minutes);
  let boughtQty = 0;
  let boughtValue = 0;
  let soldQty = 0;
  let soldValue = 0;
  let nextBuy = 0;
  let nextSell = 0;
  for (let index = entryIndex; index <= exitIndex; index += 1) {
    const bar = bars[index]!;
    const stamp = minuteStamp(bar.day, bar.minutes);
    const isLast = index === exitIndex;
    const due = (fill: JournalFill) => isLast || minuteStamp(fill.day, fill.minutes) <= stamp;
    while (nextBuy < position.buys.length && due(position.buys[nextBuy]!)) {
      const fill = position.buys[nextBuy]!;
      boughtQty += fill.qty;
      boughtValue += fill.price * fill.qty;
      nextBuy += 1;
    }
    const held = boughtQty - soldQty;
    const sellsNow: { readonly fill: JournalFill; readonly qty: number }[] = [];
    while (nextSell < position.sells.length && due(position.sells[nextSell]!.fill)) {
      sellsNow.push(position.sells[nextSell]!);
      nextSell += 1;
    }
    if (held > 0 && boughtQty > 0) {
      const average = boughtValue / boughtQty;
      const price = triggerPrice(bar, index === entryIndex, sellsNow.map((sell) => sell.fill.price), stamp - entryStamp, average, limits);
      if (price !== null) {
        return {
          pnl: pnlOf(trade, boughtQty, boughtValue, soldValue + held * price, afterCost),
          exit: { day: bar.day, minutes: bar.minutes },
          changed: true,
        };
      }
    }
    for (const sell of sellsNow) {
      soldQty += sell.qty;
      soldValue += sell.fill.price * sell.qty;
    }
  }
  return positionOutcome(trade, position, afterCost);
}

function triggerPrice(
  bar: JournalBar,
  isEntryBar: boolean,
  sellPrices: readonly number[],
  elapsed: number,
  average: number,
  { stop, take, holdMinutes }: SellLimits,
): number | null {
  if (!isEntryBar && holdMinutes !== null && elapsed >= holdMinutes) return bar.o;
  const seen = isEntryBar ? [bar.c] : sellPrices.length > 0 ? [bar.o, ...sellPrices] : [bar.h, bar.l];
  if (stop !== null) {
    const level = average * (1 - stop / 100);
    if (Math.min(...seen) <= level) return isEntryBar ? bar.c : Math.min(bar.o, level);
  }
  if (take !== null) {
    const level = average * (1 + take / 100);
    if (Math.max(...seen) >= level) return isEntryBar ? bar.c : Math.max(bar.o, level);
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
  const exitsByDay = new Map<string, { readonly minutes: number; readonly pnl: number }[]>();
  let missingCount = 0;
  let pendingCount = 0;
  let sellJudgedCount = 0;

  for (const trade of ordered) {
    const bought = boughtByDay.get(trade.entryDay) ?? 0;
    const lost = lossLimit === null
      ? 0
      : (exitsByDay.get(trade.entryDay) ?? []).reduce((sum, exit) => (exit.minutes <= trade.entryMin ? sum + exit.pnl : sum), 0);
    const skipped =
      rules.some((rule) => skips(rule, trade, context))
      || (countLimit !== null && bought >= countLimit)
      || (lossLimit !== null && lost <= -lossLimit);
    if (skipped) {
      results.push({ trade, pnl: 0, skipped: true, changed: true });
      continue;
    }
    const position = positionOf(trade, rules);
    let outcome = positionOutcome(trade, position, context.afterCost);
    if (sellRules) {
      const loaded = context.barsOf(trade);
      if (loaded.kind === "pending") pendingCount += 1;
      else {
        const judged = loaded.kind === "loaded" ? sellRuleOutcome(trade, position, loaded.bars, limits, context.afterCost) : null;
        if (judged === null) missingCount += 1;
        else {
          sellJudgedCount += 1;
          outcome = judged;
        }
      }
    }
    boughtByDay.set(trade.entryDay, bought + 1);
    const exits = exitsByDay.get(outcome.exit.day);
    if (exits === undefined) exitsByDay.set(outcome.exit.day, [{ minutes: outcome.exit.minutes, pnl: outcome.pnl }]);
    else exits.push({ minutes: outcome.exit.minutes, pnl: outcome.pnl });
    results.push({ trade, pnl: outcome.pnl, skipped: false, changed: outcome.changed });
  }

  return {
    trades: results,
    total: results.reduce((sum, result) => sum + result.pnl, 0),
    changedCount: results.filter((result) => result.changed).length,
    missingCount,
    pendingCount,
    sellJudgedCount,
  };
}
