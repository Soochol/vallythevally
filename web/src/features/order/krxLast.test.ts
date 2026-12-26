import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import { daySummaryQueryKey } from "../../api/userData";
import { krxLastNow } from "./krxLast";

const NOW = Date.UTC(2026, 10, 25, 0, 0, 1);

const summary = (patch: Partial<SymbolDaySummary>): SymbolDaySummary => ({
  symbol: "005930", venue: "krx", price: null, previousClose: 70_000, open: null, high: null, low: null, volume: null, tradeValueWon: null, t: null, ...patch,
});

function read(data: SymbolDaySummary, ageMs: number): number | null {
  const client = new QueryClient();
  client.setQueryData(daySummaryQueryKey("005930", "krx"), data, { updatedAt: NOW - ageMs });
  return krxLastNow(client, "005930");
}

describe("krxLastNow", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["has no price", {}, 70_000],
    ["repeats the previous close", { price: 70_000 }, 70_000],
    ["shows a price nothing traded at", { price: 66_000 }, 70_000],
  ] as const)("is the previous close while KRX has not traded and the summary %s", (_, patch, last) => {
    expect(read(summary(patch), 0)).toBe(last);
  });

  it("is the traded price once KRX has traded", () => {
    expect(read(summary({ price: 70_200, volume: 1 }), 0)).toBe(70_200);
  });

  it("is unknown once it is older than 10 seconds or was never read", () => {
    expect(read(summary({ price: 70_200, volume: 1 }), 10_000)).toBe(70_200);
    expect(read(summary({ price: 70_200, volume: 1 }), 10_001)).toBeNull();
    expect(krxLastNow(new QueryClient(), "005930")).toBeNull();
  });
});
