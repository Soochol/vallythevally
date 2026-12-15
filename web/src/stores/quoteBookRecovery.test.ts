import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { ApiRequestError } from "../api/http";
import { RETRY_JITTER_MS } from "../api/retry";
import type { QuoteEvent } from "../feed/marketSocket";
import { QuoteBook } from "./quoteBook";

const quote = (symbol: SymbolCode, price: number, source: Quote["source"] = "polled"): Quote => ({
  symbol,
  price,
  change: 0,
  changeRate: 0,
  volume: 1,
  t: 1_000,
  source,
  venue: "combined",
});

interface Fetch {
  symbols: SymbolCode[];
  venue: Venue;
  resolve(quotes: Quote[]): void;
  reject(error: unknown): void;
}

function setup() {
  const fetches: Fetch[] = [];
  let emit: (e: QuoteEvent) => void = () => {};
  const book = new QuoteBook({
    socket: {
      setWatch: () => {},
      onQuotes: (handler) => {
        emit = handler;
        return () => {};
      },
    },
    fetchQuotePages: (symbols, venue) => [
      {
        symbols,
        quotes: new Promise((resolve, reject) => {
          fetches.push({ symbols: [...symbols], venue, resolve, reject });
        }),
      },
    ],
  });
  return {
    book,
    fetches,
    price: (code: SymbolCode) => book.get(code).quote?.price,
    realtime: (...quotes: Quote[]) => emit({ type: "quotes", venue: "combined", quotes }),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("QuoteBook 빈 줄 복구 한도와 예외", () => {
  test.each(["partial-200", "internal", "network"] as const)(
    "한 묶음의 빈 줄 재조회(%s)는 처음 1분 4번 이하, 그 뒤 분당 1번 이하다",
    async (mode) => {
      const { book, fetches } = setup();
      book.lease(["005930", "000660"]);
      await settle();

      let settled = 0;
      const answerAllPending = () => {
        while (settled < fetches.length) {
          const current = fetches[settled]!;
          settled += 1;
          if (mode === "partial-200") current.resolve([]);
          else if (mode === "internal") current.reject(new ApiRequestError("internal", "일시 오류"));
          else current.reject(new ApiRequestError("network", "offline"));
        }
      };
      const firstMinuteTimes: number[] = [];
      answerAllPending();
      for (let sec = 1; sec <= 60; sec += 1) {
        const before = fetches.length;
        await vi.advanceTimersByTimeAsync(1_000);
        if (fetches.length > before) {
          firstMinuteTimes.push(sec);
          answerAllPending();
        }
      }
      expect(fetches.length).toBeLessThanOrEqual(4);
      expect(firstMinuteTimes.length).toBeGreaterThanOrEqual(1);

      const afterFirstMinuteCounts: number[] = [];
      for (let minute = 0; minute < 3; minute += 1) {
        const startCount = fetches.length;
        for (let sec = 1; sec <= 60; sec += 1) {
          const before = fetches.length;
          await vi.advanceTimersByTimeAsync(1_000);
          if (fetches.length > before) answerAllPending();
        }
        afterFirstMinuteCounts.push(fetches.length - startCount);
      }
      for (const count of afterFirstMinuteCounts) {
        expect(count).toBeLessThanOrEqual(1);
      }
      expect(afterFirstMinuteCounts.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);
    },
  );

  test("이미 값이 있는 보이는 줄에는 60초 동안 추가 조회가 0번이고, 대기 중 실시간 값이 오거나 목록에서 빠진 줄은 제외한다", async () => {
    const { book, fetches, realtime } = setup();
    const release = book.lease(["005930", "000660", "035420"]);
    await settle();
    fetches[0]!.resolve([quote("005930", 71_000)]);
    await settle();

    realtime(quote("000660", 180_000, "realtime"));
    release();
    book.lease(["005930", "000660"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetches).toHaveLength(1);
  });

  test("인증·영구 오류와 영구 reason은 빈 줄 복구로 다시 묻지 않는다", async () => {
    for (const error of [
      new ApiRequestError("signed_out", "signed out"),
      new ApiRequestError("bad_request", "bad"),
      new ApiRequestError("forbidden", "forbidden"),
      new ApiRequestError("kiwoom_auth_failed", "auth"),
      new ApiRequestError("unknown_symbol", "unknown"),
      new ApiRequestError("kiwoom_unavailable", "mismatch", { reason: "symbol_mismatch", retryAt: null, manualActionRequired: false }),
      new ApiRequestError("kiwoom_unavailable", "blocked", { reason: "auth_blocked", retryAt: null, manualActionRequired: false }),
      new ApiRequestError("kiwoom_unavailable", "rejected", { reason: "business_rejected", retryAt: null, manualActionRequired: false }),
    ]) {
      const { book, fetches } = setup();
      book.lease(["005930"]);
      await settle();
      fetches[0]!.reject(error);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(fetches).toHaveLength(1);
    }
  });

  test("서버가 준 retryAt 전에는 다시 묻지 않고, retryAt 뒤에는 빈 줄을 채운다", async () => {
    vi.setSystemTime(new Date("2026-12-15T01:00:00Z"));
    const { book, fetches, price } = setup();
    book.lease(["005930"]);
    await settle();

    const retryAt = Math.floor(Date.now() / 1000) + 90;
    fetches[0]!.reject(new ApiRequestError("kiwoom_unavailable", "혼잡", { reason: "rate_limited", retryAt, manualActionRequired: false }));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(fetches).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(RETRY_JITTER_MS + 1);
    expect(fetches).toHaveLength(2);
    fetches[1]!.resolve([quote("005930", 71_000)]);
    await settle();
    expect(price("005930")).toBe(71_000);
  });

  test("자동 재시도 2번을 다 쓴 뒤 받은 retryAt 전에도 다시 묻지 않는다", async () => {
    vi.setSystemTime(new Date("2026-12-15T01:00:00Z"));
    const { book, fetches, price } = setup();
    book.lease(["005930"]);
    await settle();
    const network = new ApiRequestError("network", "offline");
    fetches[0]!.reject(network);
    await vi.advanceTimersByTimeAsync(1_000);
    fetches[1]!.reject(network);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetches).toHaveLength(3);

    const retryAt = Math.floor(Date.now() / 1000) + 45;
    fetches[2]!.reject(new ApiRequestError("kiwoom_unavailable", "혼잡", { reason: "rate_limited", retryAt, manualActionRequired: false }));
    await vi.advanceTimersByTimeAsync(44_999);
    expect(fetches).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(RETRY_JITTER_MS + 1);
    expect(fetches).toHaveLength(4);
    fetches[3]!.resolve([quote("005930", 71_000)]);
    await settle();
    expect(price("005930")).toBe(71_000);
  });
});
