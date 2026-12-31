import { useCallback, useMemo } from "react";
import type { PatternIndex } from "../journalPatternConditions";
import { resolveNote, tradePnl } from "../journalEngine";
import type { JournalNote, JournalTrade } from "../journalTypes";
import { simulateRules, type Simulation, type SimulationContext, type TradeBars } from "./ruleEngine";
import { specKey, type RuleSpec } from "./ruleModel";

export interface RuleSimulationInput {
  readonly trades: readonly JournalTrade[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly barsOf: (trade: JournalTrade) => TradeBars;
  readonly held: readonly JournalTrade[];
}

export interface RuleRun extends Simulation {
  readonly difference: number;
}

const MAX_CACHED_RUNS = 64;

export function useRuleSimulation({ trades, notes, patterns, afterCost, barsOf, held }: RuleSimulationInput) {
  const tagsOf = useCallback((trade: JournalTrade) => resolveNote(trade, notes).tags, [notes]);
  const actual = useMemo(() => trades.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0), [trades, afterCost]);
  const context = useMemo<SimulationContext>(() => ({ afterCost, tagsOf, patterns, barsOf, held }), [afterCost, tagsOf, patterns, barsOf, held]);
  const run = useMemo(() => {
    const computed = new Map<string, RuleRun>();
    return (specs: readonly RuleSpec[]): RuleRun => {
      const key = specs.map(specKey).sort().join("|");
      const known = computed.get(key);
      if (known !== undefined) return known;
      const simulation = simulateRules(trades, specs, context);
      const result = { ...simulation, difference: simulation.total - actual };
      if (computed.size >= MAX_CACHED_RUNS) computed.clear();
      computed.set(key, result);
      return result;
    };
  }, [trades, context, actual]);
  return { run, tagsOf, actual, context };
}
