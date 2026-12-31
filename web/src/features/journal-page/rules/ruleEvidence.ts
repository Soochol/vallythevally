import { tradePnl } from "../journalEngine";
import type { JournalBar, JournalTrade } from "../journalTypes";
import { PATH_AFTER_MINUTES, PATH_BEFORE_MINUTES } from "./minuteBars";
import { barStamps, entryBar, holdingBarRange, minuteStamp, riseBeforeEntry, type SimulationContext } from "./ruleEngine";
import type { RuleSpec } from "./ruleModel";

export interface HoursEvidence {
  readonly kind: "hours";
  readonly from: number;
  readonly to: number;
  readonly dots: readonly { readonly trade: JournalTrade; readonly minute: number; readonly pnl: number; readonly inside: boolean }[];
  readonly count: number;
  readonly lost: number;
  readonly total: number;
}

export type PricePath = readonly (number | null)[];

export interface ChaseEvidence {
  readonly kind: "chase";
  readonly percent: number;
  readonly paths: readonly PricePath[];
  readonly average: PricePath;
  readonly count: number;
  readonly lost: number;
  readonly total: number;
}

export interface CoolEvidence {
  readonly kind: "cool";
  readonly minutes: number;
  readonly pairs: readonly { readonly trade: JournalTrade; readonly pnl: number; readonly before: JournalTrade; readonly beforePnl: number; readonly gap: number }[];
  readonly count: number;
  readonly averageGap: number;
  readonly total: number;
}

export interface LatePath {
  readonly trade: JournalTrade;
  readonly pnl: number;
  readonly minutes: number;
  readonly values: readonly number[];
}

export interface StopEvidence {
  readonly kind: "stop";
  readonly percent: number;
  readonly paths: readonly LatePath[];
  readonly count: number;
  readonly averageLate: number;
}

export type RuleEvidence = HoursEvidence | ChaseEvidence | CoolEvidence | StopEvidence;

const MAX_PAIRS = 5;
const MAX_LATE_PATHS = 8;

type Pnl = (trade: JournalTrade) => number;
type BarsOf = (trade: JournalTrade) => readonly JournalBar[] | null;

const totalOf = (trades: readonly JournalTrade[], pnl: Pnl): number => trades.reduce((sum, trade) => sum + pnl(trade), 0);
const lostOf = (trades: readonly JournalTrade[], pnl: Pnl): number => trades.filter((trade) => pnl(trade) < 0).length;
const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

function hoursEvidence({ from, to }: Extract<RuleSpec, { kind: "hours" }>, trades: readonly JournalTrade[], pnl: Pnl): HoursEvidence | null {
  const inside = trades.filter((trade) => trade.entryMin >= from && trade.entryMin < to);
  if (inside.length === 0) return null;
  const within = new Set(inside);
  return {
    kind: "hours",
    from,
    to,
    dots: trades.map((trade) => ({ trade, minute: trade.entryMin, pnl: pnl(trade), inside: within.has(trade) })),
    count: inside.length,
    lost: lostOf(inside, pnl),
    total: totalOf(inside, pnl),
  };
}

function pathAround(trade: JournalTrade, bars: readonly JournalBar[]): PricePath {
  const entry = entryBar(bars, trade);
  if (entry === null) return [];
  const stamps = barStamps(bars);
  const at = minuteStamp(entry.fill.day, entry.fill.minutes);
  const path: (number | null)[] = [];
  let index = entry.index;
  while (index > 0 && stamps[index - 1]! >= at - PATH_BEFORE_MINUTES) index -= 1;
  for (let minute = -PATH_BEFORE_MINUTES; minute <= PATH_AFTER_MINUTES; minute += 1) {
    while (index + 1 < bars.length && stamps[index + 1]! <= at + minute) index += 1;
    const known = stamps[index]! <= at + minute && bars[index]!.day === entry.fill.day && (minute <= 0 || stamps[bars.length - 1]! >= at + minute);
    path.push(minute === 0 ? 0 : known ? (bars[index]!.c / entry.fill.price - 1) * 100 : null);
  }
  return path;
}

function averagePath(paths: readonly PricePath[]): PricePath {
  return Array.from({ length: PATH_BEFORE_MINUTES + PATH_AFTER_MINUTES + 1 }, (_, index) => {
    const known = paths.map((path) => path[index]).filter((value) => value !== null && value !== undefined);
    return known.length === 0 ? null : mean(known);
  });
}

function chaseEvidence(percent: number, trades: readonly JournalTrade[], pnl: Pnl, barsOf: BarsOf): ChaseEvidence | null {
  const chased = trades.filter((trade) => {
    const bars = barsOf(trade);
    return bars !== null && (riseBeforeEntry(bars, trade) ?? Number.NEGATIVE_INFINITY) >= percent;
  });
  if (chased.length === 0) return null;
  const paths = chased.map((trade) => pathAround(trade, barsOf(trade)!));
  return { kind: "chase", percent, paths, average: averagePath(paths), count: chased.length, lost: lostOf(chased, pnl), total: totalOf(chased, pnl) };
}

function coolEvidence(minutes: number, trades: readonly JournalTrade[], pnl: Pnl): CoolEvidence | null {
  const losses = trades.filter((trade) => pnl(trade) < 0);
  const pairs = trades.flatMap((trade) => {
    const before = losses
      .filter((loss) => loss !== trade && loss.exitDay === trade.entryDay && loss.exitMin <= trade.entryMin && trade.entryMin - loss.exitMin <= minutes)
      .reduce<JournalTrade | null>((latest, loss) => (latest === null || loss.exitMin > latest.exitMin ? loss : latest), null);
    return before === null ? [] : [{ trade, pnl: pnl(trade), before, beforePnl: pnl(before), gap: trade.entryMin - before.exitMin }];
  });
  if (pairs.length === 0) return null;
  return {
    kind: "cool",
    minutes,
    pairs: [...pairs].sort((a, b) => a.pnl - b.pnl).slice(0, MAX_PAIRS),
    count: pairs.length,
    averageGap: Math.round(mean(pairs.map(({ gap }) => gap))),
    total: pairs.reduce((sum, pair) => sum + pair.pnl, 0),
  };
}

function latePath(percent: number, trade: JournalTrade, pnl: number, bars: readonly JournalBar[]): LatePath | null {
  const range = holdingBarRange(bars, trade);
  if (range === null) return null;
  const [entry, exit] = range;
  const level = trade.avgBuy * (1 - percent / 100);
  const crossed = bars.findIndex((bar, index) => index > entry && index < exit && bar.l <= level);
  if (crossed < 0) return null;
  const stamps = barStamps(bars);
  const change = (price: number) => (price / trade.avgBuy - 1) * 100;
  const between = bars.slice(crossed + 1, exit).map((bar) => change(bar.c));
  return { trade, pnl, minutes: stamps[exit]! - stamps[crossed]!, values: [-percent, ...between, change(trade.sells.at(-1)?.price ?? trade.avgSell)] };
}

function stopEvidence(percent: number, trades: readonly JournalTrade[], pnl: Pnl, barsOf: BarsOf): StopEvidence | null {
  const late = trades.flatMap((trade) => {
    const bars = trade.entryDay === trade.exitDay && pnl(trade) < 0 ? barsOf(trade) : null;
    const path = bars === null ? null : latePath(percent, trade, pnl(trade), bars);
    return path === null ? [] : [path];
  });
  if (late.length === 0) return null;
  return {
    kind: "stop",
    percent,
    paths: [...late].sort((a, b) => b.minutes - a.minutes).slice(0, MAX_LATE_PATHS),
    count: late.length,
    averageLate: Math.round(mean(late.map((path) => path.minutes))),
  };
}

export function evidenceOf(spec: RuleSpec, trades: readonly JournalTrade[], context: SimulationContext): RuleEvidence | null {
  const pnl: Pnl = (trade) => tradePnl(trade, context.afterCost);
  const barsOf: BarsOf = (trade) => {
    const found = context.barsOf(trade);
    return found.kind === "loaded" ? found.bars : null;
  };
  switch (spec.kind) {
    case "hours":
      return spec.mode === "never" ? hoursEvidence(spec, trades, pnl) : null;
    case "chase":
      return chaseEvidence(spec.percent, trades, pnl, barsOf);
    case "cool":
      return coolEvidence(spec.minutes, trades, pnl);
    case "stop":
      return stopEvidence(spec.percent, trades, pnl, barsOf);
    default:
      return null;
  }
}
