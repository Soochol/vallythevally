import { useCallback, useMemo } from "react";
import type { PatternIndex } from "../journalPatternConditions";
import { tradePnl } from "../journalEngine";
import type { JournalNote, JournalTrade } from "../journalTypes";
import { pnlTone } from "../pnlTone";
import { judgedTogether, usesMinuteBars, type RuleSpec } from "./ruleModel";
import { effectText, ruleName } from "./ruleText";
import { useJournalRules } from "./useJournalRules";
import { useRuleMinuteBars } from "./useRuleMinuteBars";
import { useRuleSimulation } from "./useRuleSimulation";
import "./rules.css";

interface Props {
  readonly trade: JournalTrade;
  readonly allTrades: readonly JournalTrade[];
  readonly held: readonly JournalTrade[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly demo: boolean;
  readonly today: string;
}

export function BrokenRules({ trade, allTrades, held, notes, patterns, afterCost, demo, today }: Props) {
  const { rules } = useJournalRules(demo);
  const sameDay = useMemo(
    () => allTrades.filter(({ entryDay, exitDay }) => entryDay === trade.entryDay || exitDay === trade.entryDay),
    [allTrades, trade.entryDay],
  );
  const { barsOf } = useRuleMinuteBars(sameDay, rules.some(usesMinuteBars), demo, today);
  const { run } = useRuleSimulation({ trades: sameDay, notes, patterns, afterCost, barsOf, held });
  const resultOf = useCallback((specs: readonly RuleSpec[]) => run(specs).trades.find((result) => result.trade.id === trade.id), [run, trade.id]);
  if (rules.length === 0) return null;
  const alone = rules.map((rule) => ({ rule, result: resultOf(judgedTogether(rule, rules)) }));
  const broken = alone.filter(({ result }) => result?.changed === true).map(({ rule }) => rule);
  const pending = alone.some(({ result }) => result?.unjudged === "pending");
  const unknown = alone.some(({ result }) => result === undefined || result.unjudged !== null);
  if (broken.length === 0) {
    return (
      <p className="jrn-broken" data-testid="journal-broken-rules">
        {pending ? "규칙 확인 중" : unknown ? "자료가 없어 규칙을 모두 확인하지 못했습니다" : "규칙을 모두 지켰습니다"}
      </p>
    );
  }
  const kept = (resultOf(rules)?.pnl ?? 0) - tradePnl(trade, afterCost);
  const symbolName = (code: string) => allTrades.find((each) => each.code === code)?.name ?? code;
  return (
    <p className="jrn-broken" data-testid="journal-broken-rules">
      어긴 규칙 <b>{broken.map((rule) => ruleName(rule, symbolName)).join(", ")}</b>
      {!pending && <> 지켰다면 <b className={pnlTone(kept)}>{effectText(kept)}</b></>}
    </p>
  );
}
