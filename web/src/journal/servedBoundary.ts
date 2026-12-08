import { addDays, enumerateDays, isWeekday } from "./historyPlan";

const SEARCH_WEEKDAYS = 400;

export async function findServedBoundary(refused: string, knownServed: string, isServed: (day: string) => Promise<boolean>): Promise<string> {
  const between = enumerateDays(addDays(refused, 1), addDays(knownServed, -1)).filter(isWeekday);
  const candidates = between.slice(-SEARCH_WEEKDAYS);
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (await isServed(candidates[middle]!)) high = middle;
    else low = middle + 1;
  }
  if (low === 0 && candidates.length < between.length) return addDays(refused, 1);
  return candidates[low] ?? knownServed;
}
