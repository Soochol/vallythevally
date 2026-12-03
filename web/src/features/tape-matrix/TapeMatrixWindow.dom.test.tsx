// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { EMPTY_BOOK } from "../book/bookModel";
import type { BookFeed } from "../book/useBookFeed";

const feeds = new Map<string, BookFeed>();
const feedEnabled = new Map<string, boolean>();

vi.mock("../book/useBookFeed", () => ({
  useBookFeed: (code: string, _venue: string, _lastTrade: unknown, enabled = true) => {
    feedEnabled.set(code, enabled);
    return (
      feeds.get(code) ?? {
        book: EMPTY_BOOK,
        afterHours: null,
        lastPrice: null,
        previousClose: null,
        dayPrices: { open: null, high: null, low: null },
        connected: true,
        rejected: null,
        snapshotFailed: false,
        retry: () => {},
      }
    );
  },
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: (code: string) => ({ data: { code, name: `종목-${code}` } }),
  useSymbolSearch: () => ({ data: { rows: [] } }),
  symbolInfoQuery: (code: string) => ({ queryKey: ["symbol", code], queryFn: async () => ({ code, name: `종목-${code}` }) }),
}));

import { saveTapeMatrixConfig, TapeMatrixWindow } from "./TapeMatrixWindow";

const winId = "tm-dom" as WindowId;

beforeEach(() => {
  installDomShims();
  feeds.clear();
  feedEnabled.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("호가 미니 그리드 카드는 스냅숏 실패·실시간 끊김·구독 거절·대기 상태를 각각 구분해 표시한다", () => {
  const retry = vi.fn();
  const base: BookFeed = {
    book: EMPTY_BOOK,
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: true,
    downReason: null,
    rejected: null,
    snapshotFailed: false,
    retry,
  };
  feeds.set("005930", { ...base, snapshotFailed: true });
  feeds.set("000660", { ...base, connected: false });
  feeds.set("035420", { ...base, rejected: "kiwoom_unavailable" });
  feeds.set("035720", base);

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930", "000660", "035420", "035720"] });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  const errorCard = screen.getByTestId("tape-card-005930");
  expect(errorCard.textContent).toContain("받지 못했습니다");
  fireEvent.click(errorCard.querySelector("button.btn")!);
  expect(retry).toHaveBeenCalledTimes(1);

  expect(screen.getByTestId("tape-card-000660").textContent).toContain("실시간 끊김");
  expect(screen.getByTestId("tape-card-035420").textContent).toContain("실시간 호가 서버에 연결할 수 없습니다");
  expect(screen.getByTestId("tape-card-035720").textContent).toContain("호가 대기 중");
});

test("호가 미니 그리드 카드는 connection_limit 끊김 시 전용 안내 문구를 표시한다", () => {
  const retry = vi.fn();
  const base: BookFeed = {
    book: EMPTY_BOOK,
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: false,
    downReason: "connection_limit",
    rejected: null,
    snapshotFailed: false,
    retry,
  };
  feeds.set("005930", base);
  feeds.set("000660", {
    ...base,
    book: {
      phase: "live",
      view: {
        t: 1,
        asks: [{ price: 70_100, quantity: 10, change: 0 }],
        bids: [{ price: 70_000, quantity: 20, change: 0 }],
        totalAsk: 10,
        totalBid: 20,
        expected: null,
      },
    },
  });

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930", "000660"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("tape-disconnected-005930").textContent).toBe("동시 연결 상한 초과 · 60초마다 다시 시도");
  expect(screen.getByTestId("tape-disconnected-000660").textContent).toBe("동시 연결 상한 초과 · 60초마다 다시 시도");
});

test("호가 미니 그리드 카드는 거절과 끊김이 겹쳐도 거절 안내만 보이고 상한 배너를 함께 띄우지 않는다", () => {
  const retry = vi.fn();
  const base: BookFeed = {
    book: EMPTY_BOOK,
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: false,
    downReason: "connection_limit",
    rejected: "unknown_symbol",
    snapshotFailed: false,
    retry,
  };
  feeds.set("005930", base);
  feeds.set("000660", {
    ...base,
    rejected: "realtime_limit",
    book: {
      phase: "live",
      view: {
        t: 1,
        asks: [{ price: 70_100, quantity: 10, change: 0 }],
        bids: [{ price: 70_000, quantity: 20, change: 0 }],
        totalAsk: 10,
        totalBid: 20,
        expected: null,
      },
    },
  });

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930", "000660"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("tape-rejected-005930").textContent).toContain("종목");
  expect(screen.queryByTestId("tape-disconnected-005930")).toBeNull();
  expect(screen.getByTestId("tape-limit-000660")).toBeTruthy();
  expect(screen.queryByTestId("tape-disconnected-000660")).toBeNull();
});

test("화면 밖으로 나간 카드는 IntersectionObserver로 호가 구독을 일시 정지한다", () => {
  const callbacks = new Map<Element, IntersectionObserverCallback>();
  vi.stubGlobal(
    "IntersectionObserver",
    class IntersectionObserver {
      private readonly cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element) {
        callbacks.set(el, this.cb);
      }
      unobserve(el: Element) {
        callbacks.delete(el);
      }
      disconnect() {}
    },
  );

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930", "000660"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(feedEnabled.get("005930")).toBe(true);
  expect(feedEnabled.get("000660")).toBe(true);

  const secondCard = screen.getByTestId("tape-card-000660");
  const cb = callbacks.get(secondCard)!;
  act(() => {
    cb([{ isIntersecting: false, target: secondCard } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
  });

  expect(feedEnabled.get("005930")).toBe(true);
  expect(feedEnabled.get("000660")).toBe(false);
});

test("종목명으로 추가할 때 useSymbolSearch 캐시 객체와 키 충돌 없이 종목을 추가한다", async () => {
  const cachedSearch = {
    q: "SK하이닉스",
    filters: {},
    rows: [{ code: "000660", name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true }],
  };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(cachedSearch.rows), { status: 200, headers: { "Content-Type": "application/json" } }),
  );

  saveTapeMatrixConfig(winId, { cols: "2", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["symbols", "SK하이닉스", undefined, undefined], cachedSearch);

  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  const input = screen.getByRole("textbox", { name: "종목코드 추가" });
  fireEvent.change(input, { target: { value: "SK하이닉스" } });
  fireEvent.submit(input.closest("form")!);

  await waitFor(() => {
    expect(screen.getByTestId("tape-card-000660")).toBeTruthy();
  });
  expect(qc.getQueryData(["symbols", "SK하이닉스", undefined, undefined])).toEqual(cachedSearch);
});
