import { useEffect, useState } from "react";
import type { JournalTrade } from "../journalTypes";
import type { SimulationContext } from "./ruleEngine";
import { findRules, type FoundRules } from "./ruleFinder";

const SLICE_MS = 12;

interface Finished {
  readonly trades: readonly JournalTrade[];
  readonly context: SimulationContext;
  readonly found: FoundRules;
}

export function useRuleFinder(trades: readonly JournalTrade[], context: SimulationContext, ready: boolean): FoundRules | null {
  const [finished, setFinished] = useState<Finished | null>(null);
  useEffect(() => {
    if (!ready) return;
    const steps = findRules(trades, context);
    let timer = 0;
    const work = () => {
      const until = performance.now() + SLICE_MS;
      let step = steps.next();
      while (step.done !== true && performance.now() < until) step = steps.next();
      if (step.done === true) setFinished({ trades, context, found: step.value });
      else timer = window.setTimeout(work);
    };
    timer = window.setTimeout(work);
    return () => window.clearTimeout(timer);
  }, [trades, context, ready]);
  return ready && finished !== null && finished.trades === trades && finished.context === context ? finished.found : null;
}
