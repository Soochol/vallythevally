import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QUOTE_LATE_KEY, worstLateMinuteToday } from "../persist/quoteLateToday";
import { LATE_FORGOTTEN_MS, noteBookArrival, useQuoteLag } from "./quoteLag";

const NINE = Date.parse("2026-12-29T09:00:45+09:00");

beforeEach(() => {
  vi.useFakeTimers({ now: NINE });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
});

afterEach(() => {
  vi.advanceTimersByTime(LATE_FORGOTTEN_MS);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const late = (symbol: string) => useQuoteLag.getState().lateSecs[symbol];

test("a book that arrives late is told in seconds until one arrives on time", () => {
  noteBookArrival("005930", NINE - 12_000);
  expect(late("005930")).toBe(12);
  expect(late("000660")).toBeUndefined();
  noteBookArrival("005930", NINE - 1_000);
  expect(late("005930")).toBeUndefined();
});

test("a late mark goes away when no book follows and a book of another session is never late", () => {
  noteBookArrival("005930", NINE - 12_000);
  vi.advanceTimersByTime(LATE_FORGOTTEN_MS);
  expect(late("005930")).toBeUndefined();
  noteBookArrival("005930", Date.now() - 3_600_000);
  noteBookArrival("000660", Date.now() + 30_000);
  expect(useQuoteLag.getState().lateSecs).toEqual({});
});

test("this PC remembers the worst moment of today only", () => {
  noteBookArrival("005930", NINE - 12_000);
  noteBookArrival("000660", NINE - 37_000);
  noteBookArrival("005930", NINE - 20_000);
  vi.setSystemTime(NINE + 60_000);
  noteBookArrival("005930", NINE + 60_000 - 15_000);
  expect(worstLateMinuteToday(NINE)).toEqual({ minute: Math.floor(NINE / 60_000), secs: 37 });
  expect(JSON.parse(localStorage.getItem(QUOTE_LATE_KEY)!)).toHaveLength(2);
  expect(worstLateMinuteToday(NINE + 86_400_000)).toBeNull();
});
