import { useMemo } from "react";
import { useTradingExecutionHistory } from "../../journal/journalQueries";
import { addDays, enumerateDays, isWeekday, normalizeDay } from "../../journal/historyPlan";
import { useTradingCalendar } from "../../stores/tradingCalendar";
import { useAccountBalance } from "../order/useAccountBalance";
import { gapToToday, heldTrades, holdingsNow, runUpToToday } from "./heldTrades";
import { matchFills } from "./journalEngine";
import { combineDayExecutionsWithForensics } from "./journalNotes";
import type { JournalTrade, StoredDayExecutions } from "./journalTypes";
import { usePendingDaysBackfill } from "./usePendingDaysBackfill";

const LONGEST_GAP_DAYS = 90;

export interface HeldTrades {
  readonly trades: readonly JournalTrade[];
  readonly notice: string | null;
}

interface HeldSource {
  readonly accountRef: string | null;
  readonly enabled: boolean;
  readonly history: readonly StoredDayExecutions[];
  readonly received: ReadonlySet<string>;
  readonly viewed: readonly [string, string] | null;
  readonly viewedSettled: boolean;
  readonly today: string;
}

const NO_OPEN: ReturnType<typeof matchFills>["open"] = [];

export function useHeldTrades({ accountRef, enabled, history, received, viewed, viewedSettled, today }: HeldSource): HeldTrades {
  const { data: balance, isError } = useAccountBalance(accountRef, enabled);
  const calendar = useTradingCalendar();
  const holdings = useMemo(() => holdingsNow(balance), [balance]);
  const gap = useMemo(
    () => (enabled && viewedSettled ? gapToToday(history, received, viewed, holdings, today, calendar) : null),
    [enabled, viewedSettled, history, received, viewed, holdings, today, calendar],
  );
  const tooLong = gap !== null && gap[0] < addDays(today, -LONGEST_GAP_DAYS);
  const gapQuery = useTradingExecutionHistory(accountRef, gap, enabled && gap !== null && !tooLong);
  const gapResult = gap === null || tooLong ? undefined : gapQuery.data;
  const stalled = usePendingDaysBackfill({
    scopeKey: `${accountRef ?? ""}|${gap?.join("..") ?? ""}`,
    enabled: gap !== null && !tooLong,
    pendingDays: gapResult?.history.pendingDays ?? 0,
    isFetching: gapQuery.isFetching,
    isError: gapQuery.isError,
    refetch: gapQuery.refetch,
  });
  const run = useMemo(() => {
    if (gap === null || gapResult === undefined) return runUpToToday(history, received, today);
    const missing = new Set(gapResult.missingDays);
    const known = new Set(history.map(({ day }) => day));
    const laterDays = gapResult.history.days.map(({ day, executions }) => [normalizeDay(day), executions] as const).filter(([day]) => !known.has(day));
    const later = combineDayExecutionsWithForensics(new Map(laterDays), "", []);
    const laterReceived = enumerateDays(gap[0], gap[1]).filter((day) => isWeekday(day) && !missing.has(day));
    return runUpToToday([...history, ...later], new Set([...received, ...laterReceived]), today);
  }, [gap, gapResult, history, received, today]);
  const open = useMemo(() => (enabled ? matchFills(run, calendar).open : NO_OPEN), [enabled, run, calendar]);
  const trades = useMemo(() => heldTrades(open, holdings, today, calendar), [open, holdings, today, calendar]);
  const gapFailed = tooLong || stalled || (gapQuery.isError && gapResult === undefined);
  const gapOpen = gap !== null && run.length === 0;
  const notice =
    isError && balance === null && open.length > 0
      ? "잔고를 받지 못해 보유 중인 종목을 보이지 못합니다"
      : gapOpen
        ? gapFailed
          ? "산 뒤의 체결을 받지 못해 보유 중인 종목을 보이지 못합니다"
          : "보유 중인 종목을 확인하는 중입니다"
        : null;
  return { trades, notice };
}
