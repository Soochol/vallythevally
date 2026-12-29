import { create } from "zustand";
import { wallNow } from "../api/serverClock";
import { keepLateMinute } from "../persist/quoteLateToday";

export const SHOWN_LATE_SECS = 5;
export const LATE_FORGOTTEN_MS = 60_000;
const LONGEST_LATE_SECS = 600;

interface QuoteLagState {
  readonly lateSecs: Readonly<Record<string, number>>;
}

export const useQuoteLag = create<QuoteLagState>()(() => ({ lateSecs: {} }));

const forgetting = new Map<string, ReturnType<typeof setTimeout>>();

function clearLate(symbol: string): void {
  clearTimeout(forgetting.get(symbol));
  if (!forgetting.delete(symbol)) return;
  useQuoteLag.setState(({ lateSecs: { [symbol]: _cleared, ...rest } }) => ({ lateSecs: rest }));
}

export function noteBookArrival(symbol: string, bookAtMs: number): void {
  if (globalThis.document?.hidden === true) return;
  const nowMs = wallNow();
  const secs = Math.floor((nowMs - bookAtMs) / 1000);
  if (secs < SHOWN_LATE_SECS || secs > LONGEST_LATE_SECS) {
    if (forgetting.size > 0) clearLate(symbol);
    return;
  }
  clearTimeout(forgetting.get(symbol));
  forgetting.set(symbol, setTimeout(() => clearLate(symbol), LATE_FORGOTTEN_MS));
  if (useQuoteLag.getState().lateSecs[symbol] !== secs) useQuoteLag.setState(({ lateSecs }) => ({ lateSecs: { ...lateSecs, [symbol]: secs } }));
  keepLateMinute(nowMs, secs);
}

export const useQuoteLateSecs = (symbol: string): number | null => useQuoteLag((state) => state.lateSecs[symbol] ?? null);
