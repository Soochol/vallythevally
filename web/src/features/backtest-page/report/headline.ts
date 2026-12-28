import type { BacktestResult } from "../../../api/generated/BacktestResult";

const DAY_MS = 86_400_000;

export function spanText(firstDay: string | null, lastDay: string | null): string | null {
  if (firstDay === null || lastDay === null) return null;
  const days = Math.round((Date.parse(lastDay.slice(0, 10)) - Date.parse(firstDay.slice(0, 10))) / DAY_MS);
  if (!Number.isFinite(days) || days <= 0) return null;
  if (days >= 350) return `${Number((days / 365.25).toFixed(1))}년`;
  if (days >= 45) return `${Math.round(days / 30.44)}개월`;
  return `${days}일`;
}

export const hasNoTrades = (result: BacktestResult) => result.tradeCount === 0;

export function monthlyTitle(months: ReadonlyArray<{ value: number | null }>): string {
  const known = months.filter((month): month is { value: number } => month.value !== null);
  if (known.length === 0) return "월별 수익률";
  const earned = known.filter((month) => month.value > 0).length;
  return `${known.length}달 가운데 ${earned}달을 벌었습니다`;
}
