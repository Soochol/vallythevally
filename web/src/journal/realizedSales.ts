import type { TradingExecution } from "../api/generated/TradingExecution";
import type { RealizedDaySale } from "../api/realizedSales";
import { addDays, MAX_CACHED_DAYS_PER_ACCOUNT } from "./historyPlan";

export const REALIZED_SPAN_DAYS = 90;

export type DayRange = readonly [from: string, to: string];

export function realizedWindows(accountRef: string | null, range: DayRange | null, today: string): readonly DayRange[] {
  if (accountRef?.startsWith("kiwoom:") !== true) return [];
  const [from, to] = range ?? [addDays(today, 1 - MAX_CACHED_DAYS_PER_ACCOUNT), today];
  const windows: DayRange[] = [];
  for (let end = today; end >= from; end = addDays(end, -REALIZED_SPAN_DAYS)) {
    const start = addDays(end, 1 - REALIZED_SPAN_DAYS);
    if (start <= to) windows.push([start, end]);
  }
  return windows;
}

export function missesSoldDay(
  sales: readonly RealizedDaySale[],
  fills: ReadonlyMap<string, readonly TradingExecution[]>,
  windows: readonly DayRange[],
  today: string,
): boolean {
  const answered = new Set(sales.map((sale) => `${sale.day}|${sale.code}`));
  return [...fills].some(
    ([day, executions]) =>
      day < today &&
      windows.some(([from, to]) => day >= from && day <= to) &&
      executions.some(({ side, code }) => side === "sell" && !answered.has(`${day}|${code}`)),
  );
}
