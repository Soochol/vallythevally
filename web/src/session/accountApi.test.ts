import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiRequestError } from "../api/http";
import { useServerClock } from "../api/serverClock";
import { useServerModeStore } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import { loadAccount } from "./accountApi";

const NOW_MS = 1_800_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
  vi.spyOn(Math, "random").mockReturnValue(0);
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useServerClock.setState({ serverTimeOrigin: null });
  useAccountStore.setState({ status: null, pushes: 0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useServerClock.setState({ serverTimeOrigin: null });
  useAccountStore.setState({ status: null, pushes: 0 });
});

test("loadAccount는 429 retryAt 응답을 기다린 뒤 재시도해 로그인 상태를 저장한다", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json(
          { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
        );
      }
      return Response.json({ provider: "google", createdAt: 10, account: "acct-1" });
    }),
  );

  const pending = loadAccount();
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toBe(1);
  expect(useAccountStore.getState().status).toBeNull();

  await vi.advanceTimersByTimeAsync(1_000);
  await pending;
  expect(calls).toBe(2);
  expect(useAccountStore.getState().status).toMatchObject({ state: "signed_in", provider: "google", accountId: "acct-1" });
});

test("loadAccount는 3번 연속 429면 오류를 던지고 상태를 바꾸지 않는다", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      return Response.json(
        { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );

  const pending = loadAccount();
  const caught = pending.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await caught).toBeInstanceOf(ApiRequestError);
  expect(calls).toBe(3);
  expect(useAccountStore.getState().status).toBeNull();
});

test("loadAccount는 대기 중 abort되면 재시도를 취소한다", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      return Response.json(
        { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 10 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );

  const controller = new AbortController();
  const pending = loadAccount(controller.signal);
  const caught = pending.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toBe(1);
  controller.abort();
  await expect(caught).resolves.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(calls).toBe(1);
});
