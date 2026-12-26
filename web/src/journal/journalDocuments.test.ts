import { environmentManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiRequestError } from "../api/http";
import { retryDelay, shouldRetry } from "../api/retry";
import { useServerClock } from "../api/serverClock";
import { readJournalMonth, readJournalMonths } from "./journalDocuments";
import { journalMonthQuery } from "./journalMonthQuery";

const NOW_MS = 1_800_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
  vi.spyOn(Math, "random").mockReturnValue(0);
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

test("readJournalMonth는 429의 retryAt과 Date 헤더를 보존하고 네트워크 오류를 감싼다", async () => {
  const retryAt = NOW_MS / 1000 + 2;
  const fetcher = vi.fn(async () =>
    Response.json(
      { code: "rate_limited", message: "잠시 뒤", retryAt },
      { status: 429, headers: { Date: new Date(NOW_MS).toUTCString() } },
    ),
  );
  await expect(readJournalMonth("2026-11", fetcher as unknown as typeof fetch)).rejects.toMatchObject({
    reason: "rate_limited",
    retryAt,
  });
  expect(useServerClock.getState().serverTimeOrigin).not.toBeNull();

  const controller = new AbortController();
  await expect(
    readJournalMonth("2026-11", vi.fn(async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, controller.signal),
  ).rejects.toMatchObject({ code: "network", message: "서버에 연결하지 못했습니다" });

  const abortError = new DOMException("Aborted", "AbortError");
  controller.abort(abortError);
  await expect(
    readJournalMonth("2026-11", vi.fn(async () => { throw abortError; }) as unknown as typeof fetch, controller.signal),
  ).rejects.toBe(abortError);
});

test("readJournalMonths는 queryClient가 없으면 429 retryAt을 재시도하고 3번 연속이면 실패하며 abort 시 중단한다", async () => {
  let calls = 0;
  const retryFetcher = vi.fn(async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }
    return Response.json({ id: "2026-11", version: 2, deleted: false, body: { revision: 3, entries: [] } });
  });
  const pending = readJournalMonths(["2026-11"], retryFetcher as unknown as typeof fetch);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(pending).resolves.toEqual([{ month: "2026-11", version: 2, body: { revision: 3, entries: [] } }]);
  expect(calls).toBe(2);

  let failCalls = 0;
  const failFetcher = vi.fn(async () => {
    failCalls += 1;
    return Response.json(
      { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
      { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
    );
  });
  const failing = readJournalMonths(["2026-11"], failFetcher as unknown as typeof fetch);
  const caught = failing.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await caught).toBeInstanceOf(ApiRequestError);
  expect(failCalls).toBe(3);

  let abortCalls = 0;
  const controller = new AbortController();
  const abortFetcher = vi.fn(async () => {
    abortCalls += 1;
    return Response.json(
      { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 10 },
      { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
    );
  });
  const aborting = readJournalMonths(["2026-11"], abortFetcher as unknown as typeof fetch, controller.signal);
  const abortCaught = aborting.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await expect(abortCaught).resolves.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(abortCalls).toBe(1);
});

test("readJournalMonths는 queryClient의 기본 retry 정책을 그대로 따른다", async () => {
  let calls = 0;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) => shouldRetry(count, error),
        retryDelay: (count, error) => retryDelay(count, error),
      },
    },
  });
  const fetcher = vi.fn(async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }
    return Response.json({ id: "2026-11", version: 1, deleted: false, body: { revision: 1, entries: [] } });
  });
  const pending = readJournalMonths(["2026-11"], fetcher as unknown as typeof fetch, undefined, queryClient);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(pending).resolves.toEqual([{ month: "2026-11", version: 1, body: { revision: 1, entries: [] } }]);
  expect(calls).toBe(2);
  queryClient.clear();
});

test("메모 화면이 먼저 닫혀도 같은 달을 함께 기다리던 읽기는 끊기지 않는다", async () => {
  environmentManager.setIsServer(() => false);
  const client = new QueryClient();
  let answer = () => {};
  const fetcher = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("끊김", "AbortError")));
    answer = () => resolve(Response.json({ id: "2026-11", version: 3, deleted: false, body: { revision: 1, entries: [] } }));
  }));
  const closeNotes = new QueryObserver(client, journalMonthQuery("2026-11", fetcher as unknown as typeof fetch)).subscribe(() => {});
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  const shared = readJournalMonths(["2026-11"], fetcher as unknown as typeof fetch, undefined, client);
  closeNotes();
  answer();
  await expect(shared).resolves.toMatchObject([{ month: "2026-11", version: 3 }]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  environmentManager.setIsServer(() => typeof window === "undefined");
});
