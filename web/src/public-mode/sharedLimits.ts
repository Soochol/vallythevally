import { serverNow, useServerClock } from "../stores/serverClock";
import { isPublicMode } from "./serverMode";

export const PUBLIC_MICRO_RANGE_DAYS = 10;
export const PUBLIC_WATCH_MICRO_CHUNK = 40;
export const LOCAL_MICRO_RANGE_DAYS = 31;
export const LOCAL_WATCH_MICRO_CHUNK = 200;

export const microRangeDays = (): number => (isPublicMode() ? PUBLIC_MICRO_RANGE_DAYS : LOCAL_MICRO_RANGE_DAYS);

export const watchMicroChunk = (): number => (isPublicMode() ? PUBLIC_WATCH_MICRO_CHUNK : LOCAL_WATCH_MICRO_CHUNK);

export const PUBLIC_HISTORY_DAYS = 366;

const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

export function earliestHistoryDay(nowMs: number = serverNow(useServerClock.getState().serverTimeOrigin)): string | null {
  if (!isPublicMode()) return null;
  const day = Math.floor((nowMs + KST_OFFSET_MS) / DAY_MS) - PUBLIC_HISTORY_DAYS;
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}
