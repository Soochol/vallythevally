import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { keepReconnect, RECONNECTS_KEY, reconnectsToday, SAME_RECONNECT_MS } from "./reconnectsToday";

const NINE = Date.parse("2027-01-04T09:00:45+09:00");
const stored = new Map<string, string>();

beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
});

afterEach(() => vi.unstubAllGlobals());

test("reconnects of today are counted with the time of the last one and start over the next day", () => {
  expect(reconnectsToday(NINE)).toBeNull();
  keepReconnect(NINE);
  keepReconnect(NINE + 20_000);
  expect(reconnectsToday(NINE + 30_000)).toEqual({ count: 2, lastAtMs: NINE + 20_000 });
  expect(reconnectsToday(NINE + 86_400_000)).toBeNull();
  keepReconnect(NINE + 86_400_000);
  expect(JSON.parse(stored.get(RECONNECTS_KEY)!)).toEqual([NINE + 86_400_000]);
});

test("the same reconnect told to several tabs is counted once", () => {
  keepReconnect(NINE);
  keepReconnect(NINE + SAME_RECONNECT_MS - 1);
  expect(reconnectsToday(NINE + 5_000)?.count).toBe(1);
});

test("a reconnect at a fraction of a millisecond is counted", () => {
  keepReconnect(NINE + 0.1);
  expect(reconnectsToday(NINE + 5_000)).toEqual({ count: 1, lastAtMs: NINE });
});

test("a broken record reads as no reconnects", () => {
  stored.set(RECONNECTS_KEY, "{");
  expect(reconnectsToday(NINE)).toBeNull();
  stored.set(RECONNECTS_KEY, JSON.stringify(["x", null, NINE]));
  expect(reconnectsToday(NINE)?.count).toBe(1);
});
