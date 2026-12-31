import { useMemo, useState } from "react";
import type { RealizedDaySale } from "../../../api/realizedSales";
import { realizedWindows, type DayRange } from "../../../journal/realizedSales";
import type { JournalTrade } from "../journalTypes";
import { useRealizedSales } from "../useRealizedSales";
import { incomeDays, type IncomeDay } from "./incomeModel";

interface PickerPnl {
  readonly days: readonly IncomeDay[];
  readonly pnlByDay: ReadonlyMap<string, number>;
  readonly setYear: (year: number | null) => void;
}

export function usePickerPnl(
  accountRef: string | null,
  connected: boolean,
  trades: readonly JournalTrade[],
  sales: readonly RealizedDaySale[],
  today: string,
): PickerPnl {
  const [year, setYear] = useState<number | null>(null);
  const days = useMemo(() => incomeDays(trades, sales), [trades, sales]);
  const range = useMemo<DayRange | null>(() => (year === null ? null : [`${year}-01-01`, `${year}-12-31`]), [year]);
  const windows = useMemo(() => (range === null ? [] : realizedWindows(accountRef, range, today)), [accountRef, range, today]);
  const { data } = useRealizedSales(accountRef, windows, connected && range !== null, today);
  const pnlByDay = useMemo(() => {
    const known = data === undefined || !connected ? days : incomeDays(trades, data);
    return new Map(known.map(({ day, pnl }) => [day, pnl]));
  }, [data, connected, days, trades]);
  return { days, pnlByDay, setYear };
}
