import { kstDay } from "../lib/kst";

export interface LateMinute {
  readonly minute: number;
  readonly secs: number;
}

export const QUOTE_LATE_KEY = "vally.quoteLate";
const KEPT_LATE_MINUTES = 120;

const isLateMinute = (value: unknown): value is LateMinute => {
  const { minute, secs } = (value ?? {}) as Record<string, unknown>;
  return Number.isSafeInteger(minute) && Number.isSafeInteger(secs);
};

function read(): readonly LateMinute[] {
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(QUOTE_LATE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter(isLateMinute) : [];
  } catch {
    return [];
  }
}

const ofDay = (minutes: readonly LateMinute[], nowMs: number): readonly LateMinute[] => {
  const today = kstDay(Math.floor(nowMs / 1000));
  return minutes.filter(({ minute }) => kstDay(minute * 60) === today);
};

let latest: LateMinute | null = null;

export function keepLateMinute(nowMs: number, secs: number): void {
  const minute = Math.floor(nowMs / 60_000);
  if (latest?.minute === minute && latest.secs >= secs) return;
  latest = { minute, secs };
  const stored = ofDay(read(), nowMs);
  const worst = Math.max(secs, stored.find((entry) => entry.minute === minute)?.secs ?? 0);
  const kept = [...stored.filter((entry) => entry.minute !== minute), { minute, secs: worst }].slice(-KEPT_LATE_MINUTES);
  try {
    globalThis.localStorage?.setItem(QUOTE_LATE_KEY, JSON.stringify(kept));
  } catch {
    return;
  }
}

export function worstLateMinuteToday(nowMs: number): LateMinute | null {
  return ofDay(read(), nowMs).reduce<LateMinute | null>((worst, entry) => (worst === null || entry.secs > worst.secs ? entry : worst), null);
}
