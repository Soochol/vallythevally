import type { DayHistory } from "./generated/DayHistory";
import type { ForeignHoldingDay } from "./generated/ForeignHoldingDay";
import type { KstDate } from "./generated/KstDate";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

export function fetchForeignHoldings(symbol: SymbolCode, from: KstDate, to: KstDate, signal?: AbortSignal): Promise<DayHistory<ForeignHoldingDay>> {
  const params = new URLSearchParams({ from, to });
  return getJson<DayHistory<ForeignHoldingDay>>(`/api/symbols/${encodeURIComponent(symbol)}/foreign-holdings?${params}`, signal);
}
