import { addDays, isWeekday } from "../../journal/historyPlan";
import type { StoredDayExecutions } from "./journalTypes";

export function joined(earlier: string, later: string, received: ReadonlySet<string>): boolean {
  for (let day = addDays(earlier, 1); day < later; day = addDays(day, 1)) {
    if (isWeekday(day) && !received.has(day)) return false;
  }
  return true;
}

export function fillRuns(history: readonly StoredDayExecutions[], received: ReadonlySet<string>): readonly (readonly StoredDayExecutions[])[] {
  const runs: StoredDayExecutions[][] = [];
  for (const entry of [...history].sort((left, right) => left.day.localeCompare(right.day))) {
    const run = runs[runs.length - 1];
    if (run !== undefined && joined(run[run.length - 1]!.day, entry.day, received)) run.push(entry);
    else runs.push([entry]);
  }
  return runs;
}
