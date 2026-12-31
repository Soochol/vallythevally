import { addDays } from "../../journal/historyPlan";
import type { DayRange } from "../../journal/realizedSales";
import { fillsInOrder } from "./replay/moments";
import type { JournalSelection, JournalTrade } from "./journalTypes";

export function outside([from, to]: DayRange, [first, last]: DayRange): readonly DayRange[] {
  const before = addDays(first, -1);
  const after = addDays(last, 1);
  return [
    ...(from < first ? [[from, to < before ? to : before] as const] : []),
    ...(to > last ? [[from > after ? from : after, to] as const] : []),
  ];
}

export function daysAroundSales(soldDays: readonly string[], lookbackDays: number, first: string, known: DayRange | null): readonly DayRange[] {
  const ranges: DayRange[] = [];
  for (const day of [...new Set(soldDays)].filter((sold) => sold >= first).sort()) {
    const wanted = addDays(day, -lookbackDays);
    const from = wanted > first ? wanted : first;
    const last = ranges.at(-1);
    if (last !== undefined && from <= addDays(last[1], 1)) ranges[ranges.length - 1] = [last[0], day];
    else ranges.push([from, day]);
  }
  return known === null ? ranges : ranges.flatMap((range) => outside(range, known));
}

export function codeOfSelection(selection: JournalSelection | null): string | null {
  if (selection === null) return null;
  if (selection.kind === "symbol") return selection.code;
  return (selection.kind === "trade" ? selection.id.split(":")[0] : selection.key.split("|")[1]) ?? null;
}

export function openingBuyDay(trades: readonly JournalTrade[], [from, to]: DayRange): string | null {
  const buys = fillsInOrder(trades).filter(({ side }) => side === "buy");
  return (buys.findLast(({ day }) => day >= from && day <= to) ?? buys.at(-1))?.day ?? null;
}
