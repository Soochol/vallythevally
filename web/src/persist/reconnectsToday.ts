import { kstDay } from "../lib/kst";

export interface ReconnectsToday {
  readonly count: number;
  readonly lastAtMs: number;
}

export const RECONNECTS_KEY = "vally.directReconnects";
export const SAME_RECONNECT_MS = 1_000;
const KEPT_RECONNECTS = 500;

function ofDay(nowMs: number): readonly number[] {
  const today = kstDay(Math.floor(nowMs / 1000));
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(RECONNECTS_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter((atMs): atMs is number => Number.isSafeInteger(atMs) && kstDay(Math.floor(atMs / 1000)) === today);
  } catch {
    return [];
  }
}

export function keepReconnect(nowMs: number): void {
  const stored = ofDay(nowMs);
  const reconnectedAtMs = Math.floor(nowMs);
  if (stored.some((atMs) => Math.abs(reconnectedAtMs - atMs) < SAME_RECONNECT_MS)) return;
  try {
    globalThis.localStorage?.setItem(RECONNECTS_KEY, JSON.stringify([...stored, reconnectedAtMs].slice(-KEPT_RECONNECTS)));
  } catch {
    return;
  }
}

export function reconnectsToday(nowMs: number): ReconnectsToday | null {
  const stored = ofDay(nowMs);
  return stored.length === 0 ? null : { count: stored.length, lastAtMs: Math.max(...stored) };
}
