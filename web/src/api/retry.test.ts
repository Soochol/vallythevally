import { afterEach, expect, test, vi } from "vitest";
import { ApiRequestError } from "./http";
import { RETRY_JITTER_MS, nextQuoteRetryPlan, retryDelay, shouldRetry, withReadRetry } from "./retry";
import { useServerClock } from "./serverClock";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

const NOW = 1_794_182_400_000;
const at = (secondsFromNow: number) => NOW / 1000 + secondsFromNow;
const kiwoom = (resume: ConstructorParameters<typeof ApiRequestError>[2]) => new ApiRequestError("kiwoom_unavailable", "m", resume);

test("서버가 다시 보낼 시각을 주지 않은 실패는 자동으로 다시 보내지 않는다", () => {
  const mismatch = kiwoom({ reason: "symbol_mismatch", retryAt: null, manualActionRequired: false });
  expect(shouldRetry(0, mismatch, NOW)).toBe(false);
});

test("사람이 고쳐야 하는 실패는 다시 보내지 않는다", () => {
  const stopped = kiwoom({ reason: "unknown_failure", retryAt: null, manualActionRequired: true });
  expect(shouldRetry(0, stopped, NOW)).toBe(false);
});

test("관문이 열리는 시각이 가까우면 그 시각에 다시 보낸다", () => {
  const gated = kiwoom({ reason: "kiwoom_error", retryAt: at(30), manualActionRequired: false });
  expect(shouldRetry(0, gated, NOW)).toBe(true);
  expect(shouldRetry(2, gated, NOW)).toBe(false);
  expect(retryDelay(0, gated, NOW, () => 0)).toBe(30_000);
});

test("서버가 준 시각에 다시 보낼 때는 그 시각보다 이르지 않게 흩는다", () => {
  const gated = kiwoom({ reason: "rate_limited", retryAt: at(1), manualActionRequired: false });
  expect(retryDelay(0, gated, NOW, () => 0.5)).toBe(1_000 + RETRY_JITTER_MS / 2);
  expect(retryDelay(0, gated, NOW, () => 0.999999)).toBe(1_000 + RETRY_JITTER_MS - 1);
  expect(retryDelay(0, new ApiRequestError("network", "m"), NOW, () => 0.5)).toBe(1_000);
});

test("관문이 오래 닫혀 있으면 자동으로 다시 보내지 않는다", () => {
  const long = kiwoom({ reason: "rate_limited", retryAt: at(300), manualActionRequired: false });
  expect(shouldRetry(0, long, NOW)).toBe(false);
});

test("서버에 닿지 못했을 때만 브라우저가 스스로 다시 보낸다", () => {
  const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
  expect(shouldRetry(0, network, NOW)).toBe(true);
  expect(shouldRetry(1, network, NOW)).toBe(true);
  expect(shouldRetry(2, network, NOW)).toBe(false);
});

test("코드가 kiwoom_unavailable이라는 것만으로는 다시 보내지 않는다", () => {
  expect(shouldRetry(0, new ApiRequestError("kiwoom_unavailable", "옛 서버"), NOW)).toBe(false);
});

test("빈 줄 복구 계획은 5·15·30·60초로 커지고 복구 중 네트워크 오류가 나도 짧은 대기로 되돌아가지 않는다", () => {
  expect(nextQuoteRetryPlan(0, null, NOW)).toEqual({ delayMs: 5_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(1, null, NOW)).toEqual({ delayMs: 15_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(2, null, NOW)).toEqual({ delayMs: 30_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(3, null, NOW)).toEqual({ delayMs: 60_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(5, null, NOW)).toEqual({ delayMs: 60_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(1, new ApiRequestError("network", "offline"), NOW, true)).toEqual({ delayMs: 15_000, emptyOnly: true });
});

test("빈 줄 복구 계획은 서버 retryAt 전에는 실행하지 않고 지터를 더해 흩는다", () => {
  const long = kiwoom({ reason: "rate_limited", retryAt: at(90), manualActionRequired: false });
  expect(nextQuoteRetryPlan(0, long, NOW, false, () => 0)).toEqual({ delayMs: 90_000, emptyOnly: true });
  expect(nextQuoteRetryPlan(0, long, NOW, false, () => 0.5)).toEqual({ delayMs: 90_000 + RETRY_JITTER_MS / 2, emptyOnly: true });

  const afterAuto = kiwoom({ reason: "rate_limited", retryAt: at(45), manualActionRequired: false });
  expect(nextQuoteRetryPlan(2, afterAuto, NOW, false, () => 0)).toEqual({ delayMs: 45_000, emptyOnly: true });
});

test("빈 줄 복구 계획은 manualActionRequired, 인증·영구 코드, 영구 reason에서는 멈춘다", () => {
  expect(nextQuoteRetryPlan(0, kiwoom({ reason: "unknown_failure", retryAt: null, manualActionRequired: true }), NOW)).toBeNull();
  for (const code of ["bad_request", "forbidden", "kiwoom_auth_failed", "method_not_allowed", "not_found", "payload_too_large", "signed_out", "unknown_symbol"] as const) {
    expect(nextQuoteRetryPlan(0, new ApiRequestError(code, "m"), NOW)).toBeNull();
  }
  for (const reason of ["auth_blocked", "business_rejected", "invalid_request", "not_configured", "symbol_mismatch", "token_file", "token_invalid", "unsupported", "unsupported_by_source"] as const) {
    expect(nextQuoteRetryPlan(0, kiwoom({ reason, retryAt: null, manualActionRequired: false }), NOW)).toBeNull();
  }
});

test("시각을 주지 않으면 PC 시계가 빨라도 서버 시계로 retryAt까지 기다린다", () => {
  vi.useFakeTimers({ now: NOW + 5_000 });
  useServerClock.setState({ serverTimeOrigin: NOW - performance.now() });
  const gated = kiwoom({ reason: "rate_limited", retryAt: at(1), manualActionRequired: false });
  expect(retryDelay(0, gated, undefined, () => 0)).toBe(1_000);
  expect(nextQuoteRetryPlan(0, gated, undefined, false, () => 0)).toEqual({ delayMs: 1_000, emptyOnly: false });
});

test("withReadRetry는 첫 429에 retryAt이 있으면 기다린 뒤 성공한다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  const run = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new ApiRequestError("rate_limited", "요청이 너무 잦습니다", { reason: "rate_limited", retryAt: at(1) }))
    .mockResolvedValueOnce("ok");
  const pending = withReadRetry(run);
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(pending).resolves.toBe("ok");
  expect(run).toHaveBeenCalledTimes(2);
});

test("withReadRetry는 3번 연속 429면 마지막 오류를 던진다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  const run = vi.fn<() => Promise<string>>().mockImplementation(() => Promise.reject(new ApiRequestError("rate_limited", "요청이 너무 잦습니다", { reason: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 })));
  const pending = withReadRetry(run);
  const caught = pending.catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(caught).resolves.toBeInstanceOf(ApiRequestError);
  expect(run).toHaveBeenCalledTimes(3);
});

test("withReadRetry는 대기 중 abort되면 타이머를 취소하고 다시 호출하지 않는다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  const controller = new AbortController();
  const run = vi.fn<() => Promise<string>>().mockRejectedValue(new ApiRequestError("rate_limited", "요청이 너무 잦습니다", { reason: "rate_limited", retryAt: at(10) }));
  const pending = withReadRetry(run, controller.signal);
  const caught = pending.catch((e: unknown) => e);
  await Promise.resolve();
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(caught).resolves.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(run).toHaveBeenCalledTimes(1);
});

test("withReadRetry는 retryAt이 없거나 manualActionRequired면 바로 실패한다", async () => {
  const run = vi.fn<() => Promise<string>>().mockRejectedValue(new ApiRequestError("bad_request", "잘못된 요청"));
  await expect(withReadRetry(run)).rejects.toMatchObject({ code: "bad_request" });
  expect(run).toHaveBeenCalledTimes(1);
});
