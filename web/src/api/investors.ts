import type { DayHistory } from "./generated/DayHistory";
import type { InvestorDayHistory } from "./generated/InvestorDayHistory";
import type { InvestorNetSharesDay } from "./generated/InvestorNetSharesDay";
import type { InvestorSides } from "./generated/InvestorSides";
import type { InvestorUnit } from "./generated/InvestorUnit";
import type { KstDate } from "./generated/KstDate";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

export function investorNetSharesUrl(symbol: SymbolCode, from: KstDate, to: KstDate): string {
  const params = new URLSearchParams({ from, to });
  return `/api/symbols/${encodeURIComponent(symbol)}/investor-net-shares?${params}`;
}

export function fetchInvestorNetShares(
  symbol: SymbolCode,
  from: KstDate,
  to: KstDate,
  signal?: AbortSignal,
): Promise<DayHistory<InvestorNetSharesDay>> {
  return getJson<DayHistory<InvestorNetSharesDay>>(investorNetSharesUrl(symbol, from, to), signal);
}

export function investorDaysUrl(
  symbol: SymbolCode,
  from: KstDate,
  to: KstDate,
  unit: InvestorUnit,
): string {
  const params = new URLSearchParams({ from, to, unit });
  return `/api/symbols/${encodeURIComponent(symbol)}/investor-days?${params}`;
}

export function fetchInvestorDays(
  symbol: SymbolCode,
  from: KstDate,
  to: KstDate,
  unit: InvestorUnit,
  signal?: AbortSignal,
): Promise<InvestorDayHistory> {
  return getJson<InvestorDayHistory>(investorDaysUrl(symbol, from, to, unit), signal);
}

export function fetchInvestorSides(symbol: SymbolCode, signal?: AbortSignal): Promise<InvestorSides> {
  return getJson<InvestorSides>(`/api/symbols/${encodeURIComponent(symbol)}/investor-sides`, signal);
}
