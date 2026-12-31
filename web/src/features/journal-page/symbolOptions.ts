import type { HeldInPeriod } from "./heldTrades";
import type { JournalTrade } from "./journalTypes";
import type { OpenSale } from "./realizedTrades";

export function symbolNamesOf(trades: readonly JournalTrade[], held: HeldInPeriod, sales: readonly OpenSale[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const sale of sales) names.set(sale.code, sale.name);
  for (const trade of [...trades, ...held.period]) names.set(trade.code, trade.name);
  return names;
}

export function symbolOptionsOf(inPeriod: ReadonlyMap<string, string>, every: ReadonlyMap<string, string>, picked: string | null): readonly (readonly [string, string])[] {
  const names = new Map(inPeriod);
  if (picked !== null && !names.has(picked)) names.set(picked, every.get(picked) ?? picked);
  return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
}
