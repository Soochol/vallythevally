import { describe, expect, test } from "vitest";
import { ApiRequestError } from "../../api/http";
import { backoffDelaySec, classifyLiveError, kstDateOf, nextMarketOpenKstMs } from "./useScreenerLive";

const kstMs = (isoKst: string) => Date.parse(`${isoKst}+09:00`);

describe("useScreenerLive scheduling and error classification", () => {
  test("nextMarketOpenKstMs schedules 08:00 KST on next trading weekday", () => {
    expect(nextMarketOpenKstMs(kstMs("2026-11-06T07:30:00"))).toBe(kstMs("2026-11-06T08:00:00"));
    expect(nextMarketOpenKstMs(kstMs("2026-11-06T20:30:00"))).toBe(kstMs("2026-11-09T08:00:00"));
    expect(nextMarketOpenKstMs(kstMs("2026-11-07T12:00:00"))).toBe(kstMs("2026-11-09T08:00:00"));
    expect(nextMarketOpenKstMs(kstMs("2026-11-08T12:00:00"))).toBe(kstMs("2026-11-09T08:00:00"));
    expect(nextMarketOpenKstMs(kstMs("2026-11-09T20:05:00"))).toBe(kstMs("2026-11-10T08:00:00"));
  });

  test("kstDateOf detects KST day rollover across midnight", () => {
    expect(kstDateOf(kstMs("2026-11-06T23:59:59"))).toBe("2026-11-06");
    expect(kstDateOf(kstMs("2026-11-07T00:00:00"))).toBe("2026-11-07");
  });

  test("backoffDelaySec doubles from 2s up to 60s cap", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffDelaySec)).toEqual([2, 4, 8, 16, 32, 60, 60]);
  });

  test("classifyLiveError separates stop, status-wait, retryAt, and exponential backoff", () => {
    const nowMs = 1_762_400_000_000;
    expect(classifyLiveError(new ApiRequestError("screener_not_ready", "refetch", { reason: "refetch_required" }), nowMs, 0)).toEqual({
      action: "stop",
      reason: "refetch_required",
      message: "refetch",
    });
    expect(classifyLiveError(new ApiRequestError("bad_request", "bad"), nowMs, 0)).toEqual({
      action: "stop",
      reason: "bad_request",
      message: "bad",
    });
    expect(classifyLiveError(new ApiRequestError("screener_not_ready", "no minute", { reason: "minute_unavailable" }), nowMs, 0)).toEqual({
      action: "stop",
      reason: "unsupported",
      message: "no minute",
    });
    expect(classifyLiveError(new ApiRequestError("screener_not_ready", "updating", { reason: "updating" }), nowMs, 0)).toEqual({
      action: "pause_status",
      reason: "updating",
    });
    expect(classifyLiveError(new ApiRequestError("kiwoom_unavailable", "limit", { reason: "rate_limited", retryAt: 1_762_400_045 }), nowMs, 0)).toEqual({
      action: "backoff",
      retryAt: 1_762_400_045_000,
      failures: 0,
      message: "limit",
      fromServerRetryAt: true,
    });
    expect(classifyLiveError(new ApiRequestError("network", "offline"), nowMs, 0)).toEqual({
      action: "backoff",
      retryAt: nowMs + 2_000,
      failures: 1,
      message: "offline",
      fromServerRetryAt: false,
    });
    expect(classifyLiveError(new ApiRequestError("internal", "boom"), nowMs, 5)).toEqual({
      action: "backoff",
      retryAt: nowMs + 60_000,
      failures: 6,
      message: "boom",
      fromServerRetryAt: false,
    });
  });
});
