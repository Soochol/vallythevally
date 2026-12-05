import { expect, test } from "vitest";
import { ApiRequestError } from "../api/http";
import { BACKOFF_STEPS_MS, backoffDelayMs, RETRY_AT_CEILING_MS, retryDelayMs } from "./backoff";

const NOW_MS = 1_800_000_000_000;

test("백오프는 15초에서 시작해 두 배씩 늘다 2분에서 멈춘다", () => {
  expect(BACKOFF_STEPS_MS).toEqual([15_000, 30_000, 60_000, 120_000]);
  expect([1, 2, 3, 4, 5, 50].map((failures) => backoffDelayMs(failures, () => 0.5))).toEqual([15_000, 30_000, 60_000, 120_000, 120_000, 120_000]);
});

test("흩어짐은 아래 -20%, 위 +20%", () => {
  expect(backoffDelayMs(1, () => 0)).toBe(12_000);
  expect(backoffDelayMs(1, () => 1)).toBe(18_000);
  expect(backoffDelayMs(4, () => 0)).toBe(96_000);
});

test("다시 시도할 시각이 있으면 그보다 일찍 묻지 않는다", () => {
  const error = new ApiRequestError("kiwoom_unavailable", "m", { retryAt: NOW_MS / 1000 + 40 });
  for (const random of [0, 0.5, 1]) expect(retryDelayMs(1, error, NOW_MS, () => random)).toBeGreaterThanOrEqual(40_000);
  expect(retryDelayMs(1, error, NOW_MS, () => 1)).toBe(48_000);
});

test("너무 먼 시각은 상한까지만 기다리고, 시각이 없거나 지났으면 백오프를 쓴다", () => {
  const far = new ApiRequestError("kiwoom_unavailable", "m", { retryAt: NOW_MS / 1000 + 86_400 });
  expect(retryDelayMs(1, far, NOW_MS, () => 0)).toBe(RETRY_AT_CEILING_MS);
  const past = new ApiRequestError("kiwoom_unavailable", "m", { retryAt: NOW_MS / 1000 - 1 });
  expect(retryDelayMs(2, past, NOW_MS, () => 0.5)).toBe(30_000);
  expect(retryDelayMs(3, new Error("x"), NOW_MS, () => 0.5)).toBe(60_000);
});
