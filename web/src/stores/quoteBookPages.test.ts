import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { ApiRequestError } from "../api/http";
import { retryDelay } from "../api/retry";
import type { QuoteEvent } from "../feed/marketSocket";
import { QuoteBook } from "./quoteBook";

const PAGE_SIZE = 2;

const quote = (symbol: SymbolCode, price: number, source: Quote["source"] = "polled", tradedMillionWon?: number): Quote => ({
  symbol,
  price,
  change: 0,
  changeRate: 0,
  volume: 10,
  t: 1_000,
  source,
  venue: "combined",
  ...(tradedMillionWon === undefined ? {} : { tradedMillionWon }),
});

interface Page {
  symbols: SymbolCode[];
  venue: Venue;
  resolve(quotes: Quote[]): void;
  reject(error: unknown): void;
}

function setup() {
  const pages: Page[] = [];
  let emit: (e: QuoteEvent) => void = () => {};
  const book = new QuoteBook({
    socket: {
      setWatch: () => {},
      onQuotes: (handler) => {
        emit = handler;
        return () => {};
      },
    },
    fetchQuotePages: (symbols, venue) => {
      const made = [];
      for (let i = 0; i < symbols.length; i += PAGE_SIZE) {
        const chunk = symbols.slice(i, i + PAGE_SIZE);
        made.push({ symbols: chunk, quotes: new Promise<Quote[]>((resolve, reject) => pages.push({ symbols: [...chunk], venue, resolve, reject })) });
      }
      return made;
    },
  });
  const answer = (page: Page, price: number) => page.resolve(page.symbols.map((code) => quote(code, price, "polled", 500)));
  return { book, pages, answer, emit: (e: QuoteEvent) => emit(e), realtime: (...quotes: Quote[]) => emit({ type: "quotes", venue: "combined", quotes }) };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("앞 페이지가 오면 뒤 페이지를 기다리지 않고 그 종목을 보이고 알린다", async () => {
  const { book, pages, answer } = setup();
  const notified: SymbolCode[] = [];
  for (const code of ["A", "B", "C"]) book.subscribe(code, () => notified.push(code));
  book.lease(["A", "B", "C"]);
  await settle();
  expect(pages.map((page) => page.symbols)).toEqual([["A", "B"], ["C"]]);

  answer(pages[0]!, 100);
  await settle();
  expect([book.get("A").quote?.price, book.get("B").quote?.price, book.get("C").quote]).toEqual([100, 100, undefined]);
  expect(notified).toEqual(["A", "B"]);

  answer(pages[1]!, 300);
  await settle();
  expect(book.get("C").quote?.price).toBe(300);
});

test("한 페이지만 실패하면 그 페이지 종목만 retry 규칙의 대기 뒤에 다시 묻는다", async () => {
  const { book, pages, answer } = setup();
  book.lease(["A", "B", "C", "D"]);
  await settle();
  const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
  answer(pages[0]!, 100);
  pages[1]!.reject(network);
  await settle();
  expect(pages).toHaveLength(2);

  await vi.advanceTimersByTimeAsync(retryDelay(0, network) - 1);
  expect(pages).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(pages.map((page) => page.symbols)).toEqual([["A", "B"], ["C", "D"], ["C", "D"]]);

  answer(pages[2]!, 200);
  await settle();
  expect(["A", "B", "C", "D"].map((code) => book.get(code).quote?.price)).toEqual([100, 100, 200, 200]);
});

test("실패 횟수는 다시 부른 페이지마다 따로 세어 두 번 빠른 재시도 뒤 보이는 빈 줄만 느린 복구로 넘어간다", async () => {
  const { book, pages, answer } = setup();
  book.lease(["A", "B", "C"]);
  await settle();
  answer(pages[0]!, 100);
  await settle();
  const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
  pages[1]!.reject(network);
  await vi.advanceTimersByTimeAsync(retryDelay(0, network));
  pages[2]!.reject(network);
  await vi.advanceTimersByTimeAsync(retryDelay(1, network));
  pages[3]!.reject(network);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(pages.map((page) => page.symbols)).toEqual([["A", "B"], ["C"], ["C"], ["C"], ["C"]]);
});

test("페이지가 늦게 오는 사이 거래소를 바꾸면 그 페이지 값은 쓰지 않는다", async () => {
  const { book, pages, answer } = setup();
  book.lease(["A", "B", "C"]);
  await settle();
  answer(pages[0]!, 100);
  await settle();
  book.setVenue("nxt");
  await settle();
  answer(pages[1]!, 999);
  await settle();
  expect([book.get("A").quote, book.get("C").quote]).toEqual([undefined, undefined]);
  expect(pages.slice(2).map((page) => [page.venue, page.symbols])).toEqual([["nxt", ["A", "B"]], ["nxt", ["C"]]]);
});

test("페이지보다 실시간 시세가 먼저 오면 페이지 값은 덮지 않고 거래대금만 채운다", async () => {
  const { book, pages, answer, realtime } = setup();
  book.lease(["A", "B", "C"]);
  await settle();
  answer(pages[0]!, 100);
  realtime(quote("C", 777, "realtime"));
  await settle();
  answer(pages[1]!, 300);
  await settle();
  expect(book.get("C").quote).toMatchObject({ price: 777, source: "realtime", tradedMillionWon: 500 });
});

test("앞자리로 다시 묻는 종목은 같은 틱에 들어온 일반 목록보다 앞 페이지에 선다", async () => {
  const { book, pages, answer, emit } = setup();
  book.lease(["F1", "F2"]);
  await settle();
  answer(pages[0]!, 100);
  await settle();
  emit({ type: "resync" });
  book.lease(["F1", "F2"], { front: true });
  book.lease(["N1", "N2", "N3", "N4"]);
  await settle();
  expect(pages.slice(1).map((page) => page.symbols)).toEqual([["F1", "F2"], ["N1", "N2"], ["N3", "N4"]]);
});
