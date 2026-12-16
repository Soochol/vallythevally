import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolLogo } from "../api/generated/SymbolLogo";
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
