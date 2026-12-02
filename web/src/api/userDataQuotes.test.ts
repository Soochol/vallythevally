import { afterEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../public-mode/serverMode";
import type { Quote } from "./generated/Quote";
import type { SymbolCode } from "./generated/SymbolCode";
import { fetchQuotePages, fetchQuotes, QUOTES_MAX_SYMBOLS } from "./userData";

const codes = (count: number): SymbolCode[] => Array.from({ length: count }, (_, i) => String(100_000 + i));
const quoteOf = (symbol: SymbolCode): Quote => ({ symbol, price: 1, change: 0, changeRate: 0, volume: 1, t: 1, source: "polled", venue: "krx" });
const askedSymbols = (url: string) => new URL(url, "http://local").searchParams.get("symbols")!.split(",");

afterEach(() => {
  vi.unstubAllGlobals();
  useServerModeStore.setState({ kind: "local" });
});

test("현재가 페이지는 200종목씩 나뉘고 각 페이지가 자기 종목만 묻는다", async () => {
  const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(askedSymbols(url).map(quoteOf)), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const symbols = codes(QUOTES_MAX_SYMBOLS + 1);
  const pages = fetchQuotePages(symbols, "krx");
  expect(pages.map((page) => page.symbols)).toEqual([symbols.slice(0, QUOTES_MAX_SYMBOLS), symbols.slice(QUOTES_MAX_SYMBOLS)]);
  expect((await pages[1]!.quotes).map((q) => q.symbol)).toEqual([symbols[QUOTES_MAX_SYMBOLS]]);
  expect(fetchMock.mock.calls.map(([url]) => askedSymbols(url).length)).toEqual([QUOTES_MAX_SYMBOLS, 1]);
});

test("합친 현재가 조회는 페이지 결과를 요청 순서대로 이어 붙인다", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(askedSymbols(url).map(quoteOf)), { status: 200 })));
  const symbols = codes(QUOTES_MAX_SYMBOLS + 3);
  expect((await fetchQuotes(symbols, "combined")).map((q) => q.symbol)).toEqual(symbols);
});

test("공개 모드에서도 현재가를 공개 리스너의 /api/quotes에 묻는다", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(askedSymbols(url).map(quoteOf)), { status: 200 })));
  useServerModeStore.setState({ kind: "public" });
  expect((await fetchQuotes(codes(3), "krx")).map((q) => q.symbol)).toEqual(codes(3));
});
