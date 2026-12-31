import { tradePnl } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { simulateRules, type SimulationContext } from "./ruleEngine";
import { DAY_END, DAY_START, RULE_GROUPS, type AddWhen, type FoundKind, type RuleSpec } from "./ruleModel";

export interface RuleTrial {
  readonly spec: RuleSpec;
  readonly difference: number;
  readonly changedCount: number;
  readonly firstHalf: number;
  readonly secondHalf: number;
  readonly unknownCount: number;
}

export interface RuleFinding {
  readonly kind: FoundKind;
  readonly trials: readonly RuleTrial[];
  readonly best: number;
  readonly clear: boolean;
}

export interface FoundRules {
  readonly findings: readonly RuleFinding[];
  readonly together: { readonly specs: readonly RuleSpec[]; readonly difference: number };
  readonly tradeCount: number;
}

interface MeasuredTrial extends RuleTrial {
  readonly steady: boolean;
}

const MIN_CHANGED = 5;
const MAX_SKIPPED_SHARE = 0.4;
const SIMILAR_SHARE = 0.95;
const MIN_ADDED_SHARE = 0.08;
const MAX_TOGETHER = 4;
const MAX_NAMED_TRIALS = 9;
const AFTERTHOUGHT_TAG = "손절지연";
const LOSS_LADDER = [1, 2, 3, 5, 10, 15, 20, 30, 50, 70, 100, 150, 200, 300, 500, 700, 1000, 2000, 3000, 5000, 10_000] as const;
const LOSS_CHOICES = 7;

const skippedHours: readonly (readonly [number, number])[] = [
  [DAY_START, 540], [DAY_START, 570], [DAY_START, 600],
  [570, 600], [600, 660], [660, 780], [780, 870],
  [690, DAY_END], [780, DAY_END], [870, DAY_END], [930, DAY_END],
];

const percents = (kind: "chase" | "stop" | "take", values: readonly number[]): readonly RuleSpec[] => values.map((percent) => ({ kind, percent }));
const minutes = (kind: "cool" | "hold", values: readonly number[]): readonly RuleSpec[] => values.map((value) => ({ kind, minutes: value }));

export const hasNumber = (kind: FoundKind): boolean => kind !== "hours" && kind !== "tags" && kind !== "symbols" && kind !== "add";

function lossLimits(trades: readonly JournalTrade[], afterCost: boolean): readonly number[] {
  const days = new Map<string, number>();
  for (const trade of trades) days.set(trade.exitDay, (days.get(trade.exitDay) ?? 0) + tradePnl(trade, afterCost));
  const losses = [...days.values()].filter((pnl) => pnl < 0).map((pnl) => -pnl / 10_000).sort((a, b) => a - b);
  const middle = losses[losses.length >> 1] ?? 10;
  const nearest = LOSS_LADDER.findIndex((value) => value >= middle);
  const center = nearest < 0 ? LOSS_LADDER.length - 1 : nearest;
  const from = Math.max(0, Math.min(center - (LOSS_CHOICES >> 1), LOSS_LADDER.length - LOSS_CHOICES));
  return LOSS_LADDER.slice(from, from + LOSS_CHOICES);
}

function lowestCodes(trades: readonly JournalTrade[], afterCost: boolean): readonly string[] {
  const totals = new Map<string, number>();
  for (const trade of trades) totals.set(trade.code, (totals.get(trade.code) ?? 0) + tradePnl(trade, afterCost));
  return [...totals].sort((a, b) => a[1] - b[1]).slice(0, MAX_NAMED_TRIALS).map(([code]) => code);
}

function candidates(kind: FoundKind, trades: readonly JournalTrade[], { afterCost, tagsOf }: SimulationContext): readonly RuleSpec[] {
  switch (kind) {
    case "hours":
      return skippedHours.map(([from, to]) => ({ kind, from, to, mode: "never" }));
    case "chase":
      return percents(kind, [1, 1.5, 2, 2.5, 3, 3.5, 4, 5]);
    case "cool":
      return minutes(kind, [5, 10, 15, 20, 30, 45, 60, 90]);
    case "tags":
      return [...new Set(trades.flatMap((trade) => tagsOf(trade)))].filter((tag) => tag !== AFTERTHOUGHT_TAG).map((tag) => ({ kind, tags: [tag] }));
    case "symbols":
      return lowestCodes(trades, afterCost).map((code) => ({ kind, codes: [code] }));
    case "add":
      return (["down", "up", "all"] satisfies readonly AddWhen[]).map((when) => ({ kind, when }));
    case "daily_count":
      return [1, 2, 3, 4, 5].map((count) => ({ kind, count }));
    case "daily_loss":
      return lossLimits(trades, afterCost).map((manwon) => ({ kind, manwon }));
    case "stop":
      return percents(kind, [0.5, 1, 1.5, 2, 2.5, 3, 4, 5]);
    case "take":
      return percents(kind, [1, 1.5, 2, 2.5, 3, 4, 5]);
    case "hold":
      return minutes(kind, [10, 20, 30, 45, 60, 90, 120]);
  }
}

function measure(trades: readonly JournalTrade[], spec: RuleSpec, context: SimulationContext): MeasuredTrial {
  const simulated = simulateRules(trades, [spec], context).trades;
  const results = simulated.filter(({ unjudged }) => unjudged === null).sort((a, b) => a.trade.exitOrd - b.trade.exitOrd);
  const middle = results.length >> 1;
  let firstHalf = 0;
  let secondHalf = 0;
  let largest = 0;
  let changedCount = 0;
  let skippedCount = 0;
  let skippedPnl = 0;
  let keptPnl = 0;
  results.forEach(({ trade, pnl, skipped, changed }, index) => {
    const actual = tradePnl(trade, context.afterCost);
    const difference = pnl - actual;
    if (index < middle) firstHalf += difference;
    else secondHalf += difference;
    largest = Math.max(largest, difference);
    if (changed) changedCount += 1;
    if (skipped) {
      skippedCount += 1;
      skippedPnl += actual;
    } else keptPnl += actual;
  });
  const difference = firstHalf + secondHalf;
  const keptCount = results.length - skippedCount;
  const fairlySkipped = skippedCount === 0
    || (skippedCount <= results.length * MAX_SKIPPED_SHARE && skippedPnl / skippedCount < keptPnl / Math.max(1, keptCount));
  return {
    spec,
    difference,
    changedCount,
    firstHalf,
    secondHalf,
    unknownCount: simulated.length - results.length,
    steady: fairlySkipped && changedCount >= MIN_CHANGED && firstHalf > 0 && secondHalf > 0 && difference - largest > 0,
  };
}

function judged(kind: FoundKind, measured: readonly MeasuredTrial[]): RuleFinding | null {
  if (measured.length === 0) return null;
  const numeric = hasNumber(kind);
  const trials = numeric ? measured : [...measured].sort((a, b) => b.difference - a.difference);
  const tightest = kind === "cool" ? trials.length - 1 : 0;
  const scored = trials.map((trial, index) => {
    if (!numeric) return { clear: trial.steady, score: trial.difference };
    const beside = [trials[index - 1], trials[index + 1]].filter((each) => each !== undefined);
    const score = beside.reduce((sum, each) => sum + each.difference, 2 * trial.difference) / (beside.length + 2);
    return { clear: trial.steady && index !== tightest && beside.every((each) => each.difference > 0), score };
  });
  const top = Math.max(0, ...scored.map(({ clear, score }) => (clear ? score : 0)));
  const looserLater = numeric && kind !== "cool";
  let best = -1;
  trials.forEach((trial, index) => {
    const { clear, score } = scored[index]!;
    if (!clear || score < top * SIMILAR_SHARE) return;
    const held = trials[best];
    if (held === undefined || trial.changedCount < held.changedCount || (looserLater && trial.changedCount === held.changedCount)) best = index;
  });
  const clear = best >= 0;
  if (!clear) best = trials.reduce((found, trial, index) => (trial.difference > trials[found]!.difference ? index : found), 0);
  return { kind, trials: trials.map(({ steady: _steady, ...trial }) => trial), best, clear };
}

export function* findRules(trades: readonly JournalTrade[], context: SimulationContext): Generator<void, FoundRules> {
  const findings: RuleFinding[] = [];
  for (const { kind } of RULE_GROUPS.flatMap((group) => group.kinds)) {
    const measured: MeasuredTrial[] = [];
    for (const spec of candidates(kind, trades, context)) {
      measured.push(measure(trades, spec, context));
      yield;
    }
    const finding = judged(kind, measured);
    if (finding !== null) findings.push(finding);
  }
  const actual = trades.reduce((sum, trade) => sum + tradePnl(trade, context.afterCost), 0);
  let left = findings.filter(({ clear }) => clear).map(({ trials, best }) => trials[best]!.spec);
  const specs: RuleSpec[] = [];
  let difference = 0;
  while (specs.length < MAX_TOGETHER && left.length > 0) {
    let next: { readonly spec: RuleSpec; readonly difference: number } | null = null;
    for (const spec of left) {
      const tried = simulateRules(trades, [...specs, spec], context);
      const allowed = tried.trades.filter(({ skipped }) => skipped).length <= trades.length * MAX_SKIPPED_SHARE;
      if (allowed && (next === null || tried.total - actual > next.difference)) next = { spec, difference: tried.total - actual };
      yield;
    }
    if (next === null || next.difference - difference <= difference * MIN_ADDED_SHARE) break;
    specs.push(next.spec);
    difference = next.difference;
    const taken = next.spec;
    left = left.filter((spec) => spec !== taken);
  }
  return { findings, together: { specs, difference }, tradeCount: trades.length };
}
