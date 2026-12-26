import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolLogo } from "../api/generated/SymbolLogo";
import { ApiRequestError } from "../api/http";
import { LOGO_RETRY_DELAYS_MS, SymbolLogoBook } from "./symbolLogos";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const codes = (count: number) => Array.from({ length: count }, (_, number) => String(number).padStart(6, "0"));

test("한꺼번에 나타난 종목은 100개씩 묶어 한 번만 묻고 지수는 묻지 않는다", async () => {
  const fetchLogos = vi.fn(async (_symbols: readonly string[]): Promise<SymbolLogo[]> => []);
  const book = new SymbolLogoBook(fetchLogos);
  for (const code of [...codes(140), "000000", "IDX:001"]) book.want(code);
  await vi.runAllTimersAsync();
  expect(fetchLogos.mock.calls.map(([symbols]) => symbols.length)).toEqual([100, 40]);
  for (const code of codes(140)) book.want(code);
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(2);
});

test("받은 그림만 주소로 바꿔 알리고 로고가 없는 종목은 null로 둔다", async () => {
  const book = new SymbolLogoBook(async () => [{ symbol: "005930", svg: "<svg a='#1'/>" }]);
  const heard = vi.fn();
  book.subscribe(heard);
  book.want("005930");
  book.want("000660");
  await vi.runAllTimersAsync();
  expect(book.image("005930")).toBe(`data:image/svg+xml,${encodeURIComponent("<svg a='#1'/>")}`);
  expect(book.image("000660")).toBeNull();
  expect(heard).toHaveBeenCalledTimes(1);
});

test("실패하면 정한 간격으로만 다시 묻고 다 쓰면 그만둔다", async () => {
  const fetchLogos = vi.fn(async (): Promise<SymbolLogo[]> => { throw new Error("닿지 않음"); });
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(1 + LOGO_RETRY_DELAYS_MS.length);
  expect(book.image("005930")).toBeNull();
});

test("네트워크 오류는 5초·30초·120초 뒤에 다시 묻는다", async () => {
  const fetchLogos = vi.fn(async (): Promise<SymbolLogo[]> => { throw new ApiRequestError("network", "서버에 연결하지 못했습니다"); });
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  await vi.advanceTimersByTimeAsync(50);
  expect(fetchLogos).toHaveBeenCalledTimes(1);
  for (const [index, delay] of [5_000, 30_000, 120_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(fetchLogos).toHaveBeenCalledTimes(1 + index);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchLogos).toHaveBeenCalledTimes(2 + index);
  }
});

test("로그인이 필요하다고 거절되면 다시 묻지 않는다", async () => {
  const fetchLogos = vi.fn(async (): Promise<SymbolLogo[]> => { throw new ApiRequestError("signed_out", "로그인이 필요합니다"); });
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(1);
});

test("거절된 종목도 조회가 다시 열린 뒤 새로 나타나면 로고를 받는다", async () => {
  const fetchLogos = vi.fn(async (_symbols: readonly string[]): Promise<SymbolLogo[]> => [{ symbol: "005930", svg: "<svg/>" }]);
  fetchLogos.mockRejectedValueOnce(new ApiRequestError("signed_out", "로그인이 필요합니다"));
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(book.image("005930")).toBeNull();
  book.want("005930");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetchLogos).toHaveBeenCalledTimes(2);
  expect(book.image("005930")).not.toBeNull();
});

test("clear는 모으는 타이머를 취소하고 상태를 비워 같은 종목을 다시 물을 수 있게 한다", async () => {
  const fetchLogos = vi.fn(async (_symbols: readonly string[]): Promise<SymbolLogo[]> => []);
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  book.clear();
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(0);

  book.want("005930");
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(1);
});

test("clear는 이미 진행 중인 요청이 실패해도 재시도 타이머를 예약하지 않는다", async () => {
  const deferred: { reject?: (reason: Error) => void } = {};
  const fetchLogos = vi.fn(
    () => new Promise<SymbolLogo[]>((_, reject) => { deferred.reject = reject; }),
  );
  const book = new SymbolLogoBook(fetchLogos);
  book.want("005930");
  await vi.advanceTimersByTimeAsync(50);
  expect(fetchLogos).toHaveBeenCalledTimes(1);

  book.clear();
  expect(deferred.reject).toBeDefined();
  deferred.reject?.(new Error("닿지 않음"));
  await Promise.resolve();
  expect(vi.getTimerCount()).toBe(0);
  await vi.runAllTimersAsync();
  expect(fetchLogos).toHaveBeenCalledTimes(1);
});
