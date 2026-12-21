import type { KstDate } from "../api/generated/KstDate";
import type { UnixSeconds } from "../api/generated/UnixSeconds";

export const KST_OFFSET_SECONDS = 9 * 3_600;
export const DAY_SECONDS = 86_400;

export const kstDay = (t: UnixSeconds): number => Math.floor((t + KST_OFFSET_SECONDS) / DAY_SECONDS);

export const kstDayStartOf = (day: number): UnixSeconds => day * DAY_SECONDS - KST_OFFSET_SECONDS;

export const kstDayStart = (t: UnixSeconds): UnixSeconds => kstDayStartOf(kstDay(t));

export const kstIsoDateOf = (day: number): string => new Date(day * DAY_SECONDS * 1000).toISOString().slice(0, 10);

export const kstIsoDate = (t: UnixSeconds): string => kstIsoDateOf(kstDay(t));

export function addKstDays(isoDate: string, deltaDays: number): string {
  const utcDay = Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / (DAY_SECONDS * 1000));
  return kstIsoDateOf(utcDay + deltaDays);
}

export const kstDayStartOfIsoDate = (date: KstDate): UnixSeconds =>
  Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000) - KST_OFFSET_SECONDS;
