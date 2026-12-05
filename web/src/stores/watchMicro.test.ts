import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchMicroPage } from "../api/generated/WatchMicroPage";
import { ApiRequestError } from "../api/http";
import { WatchMicroBook } from "./watchMicro";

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
