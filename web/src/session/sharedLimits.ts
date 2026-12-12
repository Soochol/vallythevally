import { kstIsoDate } from "../lib/kst";
import { serverNow, useServerClock } from "../stores/serverClock";
import { isPublicMode } from "../api/serverMode";

export const PUBLIC_MICRO_RANGE_DAYS = 10;
export const PUBLIC_WATCH_MICRO_CHUNK = 40;
export const LOCAL_MICRO_RANGE_DAYS = 31;
export const LOCAL_WATCH_MICRO_CHUNK = 200;

export const microRangeDays = (): number => (isPublicMode() ? PUBLIC_MICRO_RANGE_DAYS : LOCAL_MICRO_RANGE_DAYS);

export const watchMicroChunk = (): number => (isPublicMode() ? PUBLIC_WATCH_MICRO_CHUNK : LOCAL_WATCH_MICRO_CHUNK);

export const PUBLIC_HISTORY_DAYS = 365;

export function earliestHistoryDay(nowMs: number = serverNow(useServerClock.getState().serverTimeOrigin)): string | null {
  if (!isPublicMode()) return null;
  return kstIsoDate(Math.floor(nowMs / 1000) - PUBLIC_HISTORY_DAYS * 86_400);
}
