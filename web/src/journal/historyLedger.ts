import type { TradingExecution } from "../api/generated/TradingExecution";
import type { BrokerExecutionHistory, BrokerPast } from "../api/executionHistory";
import { isConfirmedDay, type ConfirmedDayBatchEntry, type JournalHistoryStore } from "./historyCache";
import { enumerateDays } from "./historyPlan";

export function normalizeDay(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : raw;
}

function isServedUnder(past: BrokerPast, day: string): boolean {
  switch (past.kind) {
    case "full":
      return true;
    case "served_from":
      return day >= past.day;
    case "refused_day":
      return day > past.day;
  }
}

async function writeConfirmedBatch(
  cache: JournalHistoryStore,
  accountId: string,
  keyRef: string,
  entries: readonly ConfirmedDayBatchEntry[],
  today: string,
): Promise<void> {
  if (entries.length === 0) return;
  if (cache.putConfirmedBatch !== undefined) {
    await cache.putConfirmedBatch(accountId, keyRef, entries, today);
    return;
  }
  for (const entry of entries) {
    await cache.putConfirmed(accountId, keyRef, entry.day, today, entry.executions);
  }
}

export interface HistoryLedger {
  readonly days: ReadonlyMap<string, readonly TradingExecution[]>;
  readonly today: () => string;
  readonly record: (covered: readonly [string, string], answer: BrokerExecutionHistory | null) => Promise<BrokerPast>;
}

export function createHistoryLedger(
  cache: JournalHistoryStore,
  accountId: string,
  keyRef: string,
  deviceToday: string,
  cached: ReadonlyMap<string, readonly TradingExecution[]>,
): HistoryLedger {
  const days = new Map(cached);
  let today = deviceToday;
  return {
    days,
    today: () => today,
    record: async (covered, answer) => {
      if (answer !== null && answer.history.today !== "") today = normalizeDay(answer.history.today);
      const past: BrokerPast = answer?.past ?? { kind: "full" };
      const returnedDays = new Set<string>();
      const confirmed: ConfirmedDayBatchEntry[] = [];
      for (const entry of answer?.history.days ?? []) {
        const day = normalizeDay(entry.day);
        returnedDays.add(day);
        days.set(day, entry.executions);
        if (isConfirmedDay(day, today)) confirmed.push({ day, executions: entry.executions });
      }
      if (answer === null || answer.history.pendingDays === 0) {
        for (const day of enumerateDays(covered[0], covered[1])) {
          if (!returnedDays.has(day) && isConfirmedDay(day, today) && isServedUnder(past, day)) {
            days.set(day, []);
            confirmed.push({ day, executions: [] });
          }
        }
      }
      await writeConfirmedBatch(cache, accountId, keyRef, confirmed, today);
      return past;
    },
  };
}
