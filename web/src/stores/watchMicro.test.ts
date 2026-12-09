import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchMicroPage } from "../api/generated/WatchMicroPage";
import { ApiRequestError } from "../api/http";
import { WatchMicroBook, type VisibilitySource } from "./watchMicro";

const SAMSUNG = "005930" as SymbolCode;
const NOW_MS = Date.parse("2026-11-09T10:00:00+09:00");
const ready = { state: "ready", rows: [] } as unknown as WatchMicroPage;
const down = (retryAt: number | null = null) => new ApiRequestError("kiwoom_unavailable", "m", { retryAt });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
});

afterEach(() => vi.useRealTimers());

function book(replies: (WatchMicroPage | Error)[]) {
  const asked: number[] = [];
  const fetchBatch = vi.fn(async () => {
    asked.push(Date.now() - NOW_MS);
    const reply = replies.shift() ?? ready;
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const watchBook = new WatchMicroBook(fetchBatch, () => 0.5, () => Date.now());
  watchBook.lease([SAMSUNG]);
  return { watchBook, asked, fetchBatch };
}

test("실패하면 15초→30초→1분→2분으로 늦추고 2분에서 멈추며, 성공하면 10초 주기로 돌아간다", async () => {
  const { asked } = book([down(), down(), down(), down(), down(), ready, ready]);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.advanceTimersByTimeAsync(120_000);
  await vi.advanceTimersByTimeAsync(120_000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asked).toEqual([0, 15_000, 45_000, 105_000, 225_000, 345_000, 355_000]);
});

test("서버가 다시 시도할 시각을 주면 그 시각 뒤에 다시 묻는다", async () => {
  const { asked } = book([down(NOW_MS / 1000 + 50), ready]);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(49_000);
  expect(asked).toEqual([0]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toBeGreaterThanOrEqual(50_000);
});

test("구독 목록이 바뀌면 실패 횟수를 처음부터 센다", async () => {
  const { watchBook, asked } = book([down(), down(), down()]);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(15_000);
  watchBook.lease([SAMSUNG, "000660" as SymbolCode]);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked.length).toBeGreaterThanOrEqual(3);
  await vi.advanceTimersByTimeAsync(14_000);
  expect(asked).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(asked).toHaveLength(4);
});

test("서버가 다시 시도할 시각을 준 동안에는 구독 목록이 바뀌어도 그 시각 전에 다시 묻지 않는다", async () => {
  const { watchBook, asked } = book([down(NOW_MS / 1000 + 120)]);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual([0]);
  await vi.advanceTimersByTimeAsync(5_000);
  watchBook.lease([SAMSUNG, "000660" as SymbolCode]);
  await vi.advanceTimersByTimeAsync(5_000);
  watchBook.lease([SAMSUNG, "000660" as SymbolCode, "035720" as SymbolCode]);
  await vi.advanceTimersByTimeAsync(100_000);
  expect(asked).toEqual([0]);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toBeGreaterThanOrEqual(120_000);
});

function visibility(): VisibilitySource & { setHidden(hidden: boolean): void } {
  let hidden = false;
  const handlers = new Set<() => void>();
  return {
    hidden: () => hidden,
    onChange: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    setHidden: (next) => {
      hidden = next;
      for (const handler of handlers) handler();
    },
  };
}

function visibleBook(source: ReturnType<typeof visibility>) {
  const fetchBatch = vi.fn(async (_symbols: readonly SymbolCode[]) => ready);
  const watchBook = new WatchMicroBook(fetchBatch, () => 0.5, () => Date.now(), source);
  watchBook.lease([SAMSUNG]);
  return { watchBook, fetchBatch };
}

test("문서가 숨으면 10초 사슬이 멈추고, 다시 보이면 곧바로 한 번 받고 10초 주기로 이어진다", async () => {
  const source = visibility();
  const { fetchBatch } = visibleBook(source);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetchBatch).toHaveBeenCalledTimes(3);

  source.setHidden(true);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(fetchBatch).toHaveBeenCalledTimes(3);

  source.setHidden(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchBatch).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetchBatch).toHaveBeenCalledTimes(5);
});

test("한 시간 동안 숨어 있으면 요청은 0건이고 보이는 한 시간은 361건이다", async () => {
  const visibleHour = visibility();
  const visibleRun = visibleBook(visibleHour);
  await vi.advanceTimersByTimeAsync(3_600_000);
  const whileVisible = visibleRun.fetchBatch.mock.calls.length;

  const hiddenHour = visibility();
  const hiddenRun = visibleBook(hiddenHour);
  await vi.advanceTimersByTimeAsync(0);
  hiddenHour.setHidden(true);
  const afterHide = hiddenRun.fetchBatch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3_600_000);

  expect(whileVisible).toBe(361);
  expect(hiddenRun.fetchBatch.mock.calls.length - afterHide).toBe(0);
});

test("숨은 채 구독 목록이 바뀌어도 받지 않고, 보이게 되면 새 목록으로 한 번 받는다", async () => {
  const source = visibility();
  const { watchBook, fetchBatch } = visibleBook(source);
  await vi.advanceTimersByTimeAsync(0);
  source.setHidden(true);
  watchBook.lease([SAMSUNG, "000660" as SymbolCode]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchBatch).toHaveBeenCalledTimes(1);

  source.setHidden(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchBatch).toHaveBeenCalledTimes(2);
  expect(fetchBatch.mock.calls[1]?.[0]).toEqual([SAMSUNG, "000660"]);
});

test("받는 도중 숨으면 그 요청을 끊고, 보이는 상태가 이어지는 동안 보임 알림이 와도 겹쳐 받지 않는다", async () => {
  const source = visibility();
  let signal: AbortSignal | undefined;
  const fetchBatch = vi.fn(async (_symbols: readonly SymbolCode[], abort?: AbortSignal) => {
    signal = abort;
    return ready;
  });
  const watchBook = new WatchMicroBook(fetchBatch, () => 0.5, () => Date.now(), source);
  watchBook.lease([SAMSUNG]);
  await vi.advanceTimersByTimeAsync(0);
  source.setHidden(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchBatch).toHaveBeenCalledTimes(1);

  source.setHidden(true);
  expect(signal?.aborted).toBe(true);
});

test("서버가 정한 다시 시도 시각 안에 보이게 되어도 그 시각 전에는 묻지 않는다", async () => {
  const source = visibility();
  const fetchBatch = vi.fn(async () => {
    throw down(NOW_MS / 1000 + 120);
  });
  const watchBook = new WatchMicroBook(fetchBatch, () => 0.5, () => Date.now(), source);
  watchBook.lease([SAMSUNG]);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchBatch).toHaveBeenCalledTimes(1);

  source.setHidden(true);
  await vi.advanceTimersByTimeAsync(30_000);
  source.setHidden(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchBatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(70_000);
  expect(fetchBatch).toHaveBeenCalledTimes(2);
});
