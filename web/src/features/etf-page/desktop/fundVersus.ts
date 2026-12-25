import type { Bar } from "../../../api/generated/Bar";
import { kstIsoDate } from "../../../lib/kst";

export const VERSUS_CODE = "069500";
export const VERSUS_NAME = "KODEX 200";
export const VERSUS_DAYS = 60;
export const START_MANWON = 100;
const MIN_COMPARED_DAYS = 5;

export interface VersusPoint {
  readonly date: string;
  readonly fund: number;
  readonly versus: number;
}

export function versusPoints(fundBars: readonly Bar[], versusBars: readonly Bar[]): VersusPoint[] {
  const versusClose = new Map(versusBars.map((bar) => [kstIsoDate(bar.t), bar.c]));
  const shared = fundBars.flatMap((bar) => {
    const date = kstIsoDate(bar.t);
    const versus = versusClose.get(date);
    return versus === undefined || versus <= 0 || bar.c <= 0 ? [] : [{ date, fund: bar.c, versus }];
  }).slice(-VERSUS_DAYS);
  const [first] = shared;
  if (first === undefined || shared.length < MIN_COMPARED_DAYS) return [];
  return shared.map(({ date, fund, versus }) => ({ date, fund: (fund / first.fund) * START_MANWON, versus: (versus / first.versus) * START_MANWON }));
}

export const grownText = (manwon: number): string => `${Math.round(manwon)}만원`;
