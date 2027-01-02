import { useMemo } from "react";
import type { PatternIndex } from "../journalPatternConditions";
import type { JournalNote, JournalTrade } from "../journalTypes";
import type { SimulatedTrade } from "./ruleEngine";
import { judgeTrade, NOT_JUDGED, rulesInForce, type Judgements } from "./ruleJudgement";
import { usesMinuteBars, type JournalRule } from "./ruleModel";
import { useRuleMinuteBars } from "./useRuleMinuteBars";
import { useRuleSimulation, type RuleRun } from "./useRuleSimulation";

interface JudgedTradesInput {
  readonly looked: readonly JournalTrade[];
  readonly allTrades: readonly JournalTrade[];
  readonly held: readonly JournalTrade[];
  readonly rules: readonly JournalRule[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly demo: boolean;
  readonly today: string;
}

export function useJudgedTrades({ looked, allTrades, held, rules, notes, patterns, afterCost, demo, today }: JudgedTradesInput): Judgements {
  const judgeable = useMemo(
    () => looked.flatMap((trade) => {
      const inForce = rulesInForce(trade, rules);
      return inForce.length === 0 ? [] : [{ trade, inForce }];
    }),
    [looked, rules],
  );
  const sameDays = useMemo(() => {
    const days = new Set(judgeable.map(({ trade }) => trade.entryDay));
    return allTrades.filter(({ entryDay, exitDay }) => days.has(entryDay) || days.has(exitDay));
  }, [judgeable, allTrades]);
  const { barsOf } = useRuleMinuteBars(sameDays, sameDays.length > 0 && rules.some(usesMinuteBars), demo, today);
  const { run } = useRuleSimulation({ trades: sameDays, notes, patterns, afterCost, barsOf, held });
  return useMemo(() => {
    if (judgeable.length === 0) return NOT_JUDGED;
    const indexed = new Map<RuleRun, ReadonlyMap<string, SimulatedTrade>>();
    const resultsOf = (ran: RuleRun) => {
      const known = indexed.get(ran) ?? new Map(ran.trades.map((result) => [result.trade.id, result]));
      indexed.set(ran, known);
      return known;
    };
    return new Map(judgeable.map(({ trade, inForce }) => [trade.id, judgeTrade(trade, inForce, (specs) => resultsOf(run(specs)).get(trade.id), afterCost)]));
  }, [judgeable, run, afterCost]);
}
