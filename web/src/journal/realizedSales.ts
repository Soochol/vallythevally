import { addDays } from "./historyPlan";

export const REALIZED_SPAN_DAYS = 90;

export function realizedRange(accountRef: string | null, today: string): readonly [string, string] | null {
  return accountRef?.startsWith("kiwoom:") === true ? [addDays(today, 1 - REALIZED_SPAN_DAYS), today] : null;
}
