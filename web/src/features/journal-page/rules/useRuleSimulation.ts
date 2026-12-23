import { useCallback, useMemo } from "react";
import type { PatternIndex } from "../journalPatternConditions";
import { resolveNote, tradePnl } from "../journalEngine";
import type { JournalNote, JournalTrade } from "../journalTypes";
import { simulateRules, type Simulation, type TradeBars } from "./ruleEngine";
import type { RuleSpec } from "./ruleModel";

export interface RuleSimulationInput {
  readonly trades: readonly JournalTrade[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly barsOf: (trade: JournalTrade) => TradeBars;
}

export interface RuleRun extends Simulation {
  readonly difference: number;
}

export function useRuleSimulation({ trades, notes, patterns, afterCost, barsOf }: RuleSimulationInput) {
  const tagsOf = useCallback((trade: JournalTrade) => resolveNote(trade, notes).tags, [notes]);
  const actual = useMemo(() => trades.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0), [trades, afterCost]);
  const run = useCallback(
    (specs: readonly RuleSpec[]): RuleRun => {
      const simulation = simulateRules(trades, specs, { afterCost, tagsOf, patterns, barsOf });
      return { ...simulation, difference: simulation.total - actual };
    },
    [trades, afterCost, tagsOf, patterns, barsOf, actual],
  );
  return { run, tagsOf, actual };
}
