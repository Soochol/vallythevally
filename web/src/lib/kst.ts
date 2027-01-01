import type { KstDate } from "../api/generated/KstDate";
import type { UnixSeconds } from "../api/generated/UnixSeconds";

export const KST_OFFSET_SECONDS = 9 * 3_600;
export const DAY_SECONDS = 86_400;
const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;
const DAY_MS = DAY_SECONDS * 1000;

export const kstDay = (t: UnixSeconds): number => Math.floor((t + KST_OFFSET_SECONDS) / DAY_SECONDS);

export function kstBucketStartSec(t: UnixSeconds, periodMinutes: number): UnixSeconds {
  const tod = (((t + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  return t - (tod % (periodMinutes * 60));
}

export function kstBucketStartMs(atMs: number, periodMinutes: number): number {
  const todMs = (((atMs + KST_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  return atMs - (todMs % (periodMinutes * 60_000));
}

export const kstDayStartOf = (day: number): UnixSeconds => day * DAY_SECONDS - KST_OFFSET_SECONDS;

export const kstDayStart = (t: UnixSeconds): UnixSeconds => kstDayStartOf(kstDay(t));

export const kstIsoDateOf = (day: number): string => new Date(day * DAY_SECONDS * 1000).toISOString().slice(0, 10);

export const kstIsoDate = (t: UnixSeconds): string => kstIsoDateOf(kstDay(t));

export const kstIsoMinute = (t: UnixSeconds): string => new Date((t + KST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 16);

export const kstDayOfIsoDate = (date: KstDate): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

export const addKstDays = (date: KstDate, deltaDays: number): KstDate => kstIsoDateOf(kstDayOfIsoDate(date) + deltaDays);

export const kstDayStartOfIsoDate = (date: KstDate): UnixSeconds =>
  Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000) - KST_OFFSET_SECONDS;
