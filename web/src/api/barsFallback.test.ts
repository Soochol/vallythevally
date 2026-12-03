import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchBarsPage, setUserKeyBars } from "./bars";

const failure = (status: number, reason: string | null) => new Response(JSON.stringify({ error: { code: "kiwoom_unavailable", message: "m", reason, retryAt: null, manualActionRequired: false } }), { status, headers: { "Content-Type": "application/json" } });
const userPage = { symbol: "005930", venue: "combined" as const, period: "D" as const, bars: [], current: null, nextBefore: null, seq: null };

afterEach(() => {
  setUserKeyBars(null);
  vi.unstubAllGlobals();
});

describe("운영자 키 봉 실패의 폴백", () => {
  test("운영자 키가 닿지 않는 503이면 내 키로 받는다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => failure(503, null)));
    const fallback = vi.fn(async () => userPage);
    setUserKeyBars(fallback);
    await expect(fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" })).resolves.toEqual(userPage);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  test("계정 한도(429 rate_limited)는 내 키로 돌리지 않고 그대로 알린다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => failure(429, "rate_limited")));
    const fallback = vi.fn(async () => userPage);
    setUserKeyBars(fallback);
    await expect(fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" })).rejects.toMatchObject({ code: "kiwoom_unavailable", reason: "rate_limited" });
    expect(fallback).not.toHaveBeenCalled();
  });
});
