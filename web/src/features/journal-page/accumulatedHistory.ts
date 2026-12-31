import type { ExecutionHistory } from "../../api/executionHistory";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { enumerateDays, isWeekday } from "../../journal/historyPlan";
import { normalizeDayString } from "./journalNotes";

export interface AccumulatedHistory {
  readonly accountKey: string;
  readonly days: ReadonlyMap<string, readonly TradingExecution[]>;
  readonly received: ReadonlySet<string>;
}

export const emptyHistory = (accountKey: string): AccumulatedHistory => ({ accountKey, days: new Map(), received: new Set() });

export function withHistory(held: AccumulatedHistory, accountKey: string, { history, missingDays }: ExecutionHistory): AccumulatedHistory {
  const base = held.accountKey === accountKey ? held : emptyHistory(accountKey);
  const missing = new Set(missingDays);
  const received = new Set(base.received);
  const days = new Map(base.days);
  const returned = new Set<string>();
  for (const entry of history.days) {
    const day = normalizeDayString(entry.day);
    returned.add(day);
    days.set(day, entry.executions);
  }
  if (history.pendingDays === 0) {
    const from = normalizeDayString(history.from);
    const to = normalizeDayString(history.to);
    for (const day of base.days.keys()) {
      if (day >= from && day <= to && !returned.has(day) && !missing.has(day)) days.delete(day);
    }
  }
  const lastDay = history.to < history.today ? history.to : history.today;
  for (const day of enumerateDays(normalizeDayString(history.from), normalizeDayString(lastDay))) {
    if (isWeekday(day) && !missing.has(day)) received.add(day);
  }
  return { accountKey, days, received };
}
