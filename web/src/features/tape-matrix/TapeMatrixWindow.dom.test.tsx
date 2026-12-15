// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { type WindowId, windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { quoteBook, viBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { EMPTY_BOOK } from "../book/bookModel";
import type { BookFeed } from "../book/useBookFeed";
import { gridFromLegacy } from "../../layout/windows/tapeMatrixConfig";

const feeds = new Map<string, BookFeed>();
const feedEnabled = new Map<string, boolean>();
let searchRows: { code: string; name: string; kind: string; market: string; nxtEnabled: boolean }[] = [];

vi.mock("../book/useBookFeed", () => ({
  useBookFeed: (code: string, _venue: string, _lastTrade: unknown, enabled = true) => {
    feedEnabled.set(code, enabled);
    return (
      feeds.get(code) ?? {
        book: EMPTY_BOOK,
        closingDepth: null,
        afterHours: null,
        lastPrice: null,
        lastPriceAt: null,
        previousClose: null,
        dayPrices: { open: null, high: null, low: null },
        connected: true,
        downReason: null,
        rejected: null,
        snapshotFailed: false,
        retry: () => {},
      }
    );
  },
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: (code: string) => ({ data: { code, name: `종목-${code}` } }),
  useSymbolSearch: (q: string) => ({ data: { rows: q ? searchRows : [] }, isFetching: false }),
  symbolInfoQuery: (code: string) => ({ queryKey: ["symbol", code], queryFn: async () => ({ code, name: `종목-${code}` }) }),
}));

import { TapeMatrixWindow } from "./TapeMatrixWindow";

const winId = windowId("tm-dom");

interface LegacySeed {
  readonly cols?: "auto" | "2" | "3" | "4";
  readonly depth?: "fit" | "5" | "10";
  readonly symbols?: readonly SymbolCode[];
}

function seedTapeMatrix(id: WindowId, patch: LegacySeed = {}) {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id, link: null, kind: "tape_matrix" },
    ],
  });
  if (Object.keys(patch).length > 0) {
    useLayoutStore.getState().setWindowTapeMatrix(id, { grid: gridFromLegacy(patch.symbols, patch.cols) });
  }
}

function makeBookFeed(overrides: Partial<BookFeed> = {}): BookFeed {
  return {
    book: EMPTY_BOOK,
    closingDepth: null,
    afterHours: null,
    lastPrice: null,
    lastPriceAt: null,
    previousClose: null,
    dayPrices: { open: null, high: null, low: null },
    connected: true,
    downReason: null,
    rejected: null,
    snapshotFailed: false,
    retry: () => {},
    ...overrides,
  };
}

function tenLevelBook(basePrice: number, count = 10, expected: { price: number; qty: number } | null = null): BookFeed["book"] {
  const asks = Array.from({ length: count }, (_, i) => ({ price: basePrice + (i + 1) * 100, quantity: (i + 1) * 100, change: 0 }));
  const bids = Array.from({ length: count }, (_, i) => ({ price: basePrice - i * 100, quantity: (i + 1) * 120, change: 0 }));
  return {
    phase: "live",
    view: {
      t: 1,
      asks,
      bids,
      totalAsk: asks.reduce((sum, l) => sum + l.quantity, 0),
      totalBid: bids.reduce((sum, l) => sum + l.quantity, 0),
      expected,
    },
  };
}

const EMPTY_WATCH_QUOTE = { quote: undefined, limited: false, stale: false } as const;

beforeEach(() => {
  installDomShims();
  feeds.clear();
  feedEnabled.clear();
  searchRows = [];
  localStorage.clear();
  useSelectionStore.getState().clearToasts();
  vi.spyOn(quoteBook, "lease").mockImplementation(() => () => {});
  vi.spyOn(quoteBook, "subscribe").mockImplementation(() => () => {});
  vi.spyOn(quoteBook, "get").mockImplementation(() => EMPTY_WATCH_QUOTE);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("호가 미니 그리드 카드는 스냅숏 실패·실시간 끊김·구독 거절·대기 상태를 각각 구분해 표시한다", () => {
  const retry = vi.fn();
  const base = makeBookFeed({ retry });
  feeds.set("005930", { ...base, snapshotFailed: true });
  feeds.set("000660", { ...base, connected: false });
  feeds.set("035420", { ...base, rejected: "kiwoom_unavailable" });
  feeds.set("035720", base);

  seedTapeMatrix(winId, { cols: "2", symbols: ["005930", "000660", "035420", "035720"] });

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
  const base = makeBookFeed({ connected: false, downReason: "connection_limit" });
  feeds.set("005930", base);
  feeds.set("000660", {
    ...base,
    book: tenLevelBook(70_000, 1),
  });

  seedTapeMatrix(winId, { cols: "2", symbols: ["005930", "000660"] });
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
  const base = makeBookFeed({
    connected: false,
    downReason: "connection_limit",
    rejected: "unknown_symbol",
  });
  feeds.set("005930", base);
  feeds.set("000660", {
    ...base,
    rejected: "realtime_limit",
    book: tenLevelBook(70_000, 1),
  });

  seedTapeMatrix(winId, { cols: "2", symbols: ["005930", "000660"] });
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

  seedTapeMatrix(winId, { cols: "2", symbols: ["005930", "000660"] });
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

  seedTapeMatrix(winId, { cols: "2", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["symbols", "SK하이닉스", undefined, undefined], cachedSearch);

  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByTestId("tape-add-btn"));
  const input = screen.getByRole("textbox", { name: "종목 검색" });
  fireEvent.change(input, { target: { value: "SK하이닉스" } });
  fireEvent.submit(input.closest("form")!);

  await waitFor(() => {
    expect(screen.getByTestId("tape-card-000660")).toBeTruthy();
  });
  expect(qc.getQueryData(["symbols", "SK하이닉스", undefined, undefined])).toEqual(cachedSearch);
});

test("검색 팝오버에서 ↑↓·Enter로 종목을 추가하고 이미 있는 종목·12종목 가득 참을 안내한다", async () => {
  searchRows = [
    { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true },
    { code: "000660", name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true },
  ];
  seedTapeMatrix(winId, { cols: "2", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByTestId("tape-add-btn"));
  const input = screen.getByRole("textbox", { name: "종목 검색" });
  fireEvent.change(input, { target: { value: "삼" } });

  const options = screen.getAllByRole("option");
  expect(options).toHaveLength(2);
  expect(options[0]!.textContent).toContain("이미 있음");
  expect(options[0]!.getAttribute("aria-selected")).toBe("true");

  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(screen.getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");

  fireEvent.submit(input.closest("form")!);
  await waitFor(() => {
    expect(screen.getByTestId("tape-card-000660")).toBeTruthy();
  });
  unmount();

  const fullSymbols = Array.from({ length: 12 }, (_, index) => String(100000 + index));
  seedTapeMatrix(winId, { cols: "3", symbols: fullSymbols });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId("tape-add-btn"));
  expect(screen.getByTestId("tape-add-full").textContent).toContain("12종목이 가득 찼습니다");
});

test("표시 설정 팝오버에서 단수·옵션을 전환하고 전체 비우기 후 되돌리기가 동작한다", () => {
  feeds.set("005930", makeBookFeed({ lastPrice: 70_000, previousClose: 69_000, book: tenLevelBook(70_000, 10) }));
  seedTapeMatrix(winId, { cols: "2", depth: "5", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("tape-card-005930").querySelectorAll(".tm-lvl")).toHaveLength(10);
  fireEvent.click(screen.getByTestId("tape-settings-btn"));
  const pop = screen.getByTestId("tape-settings-popover");
  fireEvent.click(pop.querySelector('button[aria-pressed="false"]')!);

  fireEvent.click(screen.getByLabelText("잔량 막대"));
  expect(screen.getByTestId("tape-card-005930").hasAttribute("data-nobars")).toBe(true);

  fireEvent.click(screen.getByTestId("tape-clear-all-btn"));
  expect(screen.queryByTestId("tape-card-005930")).toBeNull();
  const undo = useSelectionStore.getState().toast?.undo;
  expect(undo?.available()).toBe(true);
  act(() => {
    undo!.run();
  });
  expect(screen.getByTestId("tape-card-005930")).toBeTruthy();
});

test("10단 데이터에서 depth=10이면 20행, depth=5면 10행을 그리고 현재가·예상체결·단일가 빈 행을 표시한다", () => {
  feeds.set(
    "005930",
    makeBookFeed({
      lastPrice: 70_000,
      previousClose: 69_000,
      book: tenLevelBook(70_000, 10, { price: 70_200, qty: 1500 }),
    }),
  );
  feeds.set(
    "000660",
    makeBookFeed({
      lastPrice: 180_000,
      previousClose: 179_000,
      book: tenLevelBook(180_000, 3),
    }),
  );

  seedTapeMatrix(winId, { cols: "2", depth: "10", symbols: ["005930", "000660"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  const card10 = screen.getByTestId("tape-card-005930");
  expect(card10.querySelectorAll(".tm-lvl")).toHaveLength(20);
  expect(card10.querySelectorAll(".tm-lvl[data-current]")).toHaveLength(1);
  expect(card10.querySelectorAll(".tm-lvl[data-expected]")).toHaveLength(1);
  expect(screen.getByTestId("tape-expected-005930").textContent).toContain("70,200");

  const callAuctionCard = screen.getByTestId("tape-card-000660");
  expect(callAuctionCard.querySelectorAll(".tm-lvl")).toHaveLength(20);
  expect(callAuctionCard.querySelectorAll(".tm-lvl[data-empty]")).toHaveLength(14);
  unmount();

  seedTapeMatrix(winId, { cols: "2", depth: "5", symbols: ["005930"] });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("tape-card-005930").querySelectorAll(".tm-lvl")).toHaveLength(10);
});

test("연동 색이 없는 창에서 카드를 누르면 활성 차트에 종목을 연다", async () => {
  const chartId = windowId("chart-active");
  const matrixId = windowId("tm-unlinked");
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { id: chartId, link: null, kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      { id: matrixId, link: null, kind: "tape_matrix", grid: gridFromLegacy(["000660"], "2") },
    ],
  });
  useSelectionStore.setState({ activeCell: chartId });
  feeds.set("000660", makeBookFeed({ lastPrice: 185_000, previousClose: 180_000, book: tenLevelBook(185_000, 5) }));

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={matrixId} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByTestId("tape-card-000660"));
  await waitFor(() => {
    const chart = useLayoutStore.getState().layout.windows.find((w) => w.id === chartId);
    expect(chart && chart.kind === "chart" ? chart.symbol : null).toBe("000660");
  });
});

test("카드 현재가는 quoteBook 실시간 시세를 우선 사용한다", () => {
  const liveQuote = {
    quote: {
      symbol: "005930",
      price: 72_500,
      change: 1_500,
      changeRate: 2.11,
      volume: 1_000_000,
      t: 1_764_200_000,
      source: "realtime" as const,
      venue: "combined" as const,
    },
    limited: false,
    stale: false,
  };
  vi.mocked(quoteBook.get).mockImplementation((code) => (code === "005930" ? liveQuote : EMPTY_WATCH_QUOTE));
  feeds.set("005930", makeBookFeed({ lastPrice: 70_000, previousClose: 69_000, book: tenLevelBook(72_500, 5) }));
  seedTapeMatrix(winId, { cols: "2", depth: "5", symbols: ["005930"] });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  const card = screen.getByTestId("tape-card-005930");
  expect(card.querySelector(".tm-card-price")?.textContent).toBe("72,500");
  expect(card.querySelector(".tm-card-rate")?.textContent).toBe("+2.11%");
  expect(quoteBook.lease).toHaveBeenCalledWith(["005930"]);
});

test("관심종목 그룹으로 채우기·더하기와 되돌리기가 동작한다", () => {
  useWatchlistStore.setState({
    lists: [
      {
        id: "w1",
        name: "기본",
        symbols: ["005930", "000660", "042700", "IDX:001"],
        groups: [
          { id: "semi", name: "반도체", symbols: ["000660", "042700"] },
          { id: "extra", name: "추가군", symbols: ["035420", "035720"] },
        ],
      },
    ],
  });
  seedTapeMatrix(winId, { cols: "2", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByTestId("tape-group-btn"));
  fireEvent.click(screen.getByTestId("tape-group-fill-group:w1:semi"));
  expect(screen.queryByTestId("tape-card-005930")).toBeNull();
  expect(screen.getByTestId("tape-card-000660")).toBeTruthy();
  expect(screen.getByTestId("tape-card-042700")).toBeTruthy();

  const undoFill = useSelectionStore.getState().toast?.undo;
  expect(undoFill?.available()).toBe(true);
  act(() => {
    undoFill!.run();
  });
  expect(screen.getByTestId("tape-card-005930")).toBeTruthy();
  expect(screen.queryByTestId("tape-card-000660")).toBeNull();

  fireEvent.click(screen.getByTestId("tape-group-btn"));
  fireEvent.click(screen.getByTestId("tape-group-append-group:w1:extra"));
  expect(screen.getByTestId("tape-card-005930")).toBeTruthy();
  expect(screen.getByTestId("tape-card-035420")).toBeTruthy();
  expect(screen.getByTestId("tape-card-035720")).toBeTruthy();
});

test("편집 모드에서 순서 이동·종목 교체·삭제(되돌리기)와 빈 칸 카드 숨김이 동작한다", () => {
  searchRows = [
    { code: "042700", name: "한미반도체", kind: "common", market: "kospi", nxtEnabled: false },
  ];
  seedTapeMatrix(winId, { cols: "3", symbols: ["005930", "000660"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("tape-ghost-card")).toBeTruthy();

  fireEvent.click(screen.getByTestId("tape-edit-btn"));
  expect(screen.queryByTestId("tape-ghost-card")).toBeNull();

  fireEvent.click(screen.getByTestId("tape-move-next-005930"));
  const cardsAfterMove = Array.from(screen.getByTestId("tape-matrix-grid").querySelectorAll<HTMLElement>("[data-code]")).map(
    (el) => el.dataset.code,
  );
  expect(cardsAfterMove).toEqual(["000660", "005930"]);

  fireEvent.click(screen.getByTestId("tape-replace-005930"));
  const input = screen.getByRole("textbox", { name: "종목 검색" });
  fireEvent.change(input, { target: { value: "한미" } });
  fireEvent.submit(input.closest("form")!);
  expect(screen.getByTestId("tape-card-042700")).toBeTruthy();
  expect(screen.queryByTestId("tape-card-005930")).toBeNull();

  fireEvent.click(screen.getByTestId("tape-remove-042700"));
  expect(screen.queryByTestId("tape-card-042700")).toBeNull();
  const undoRemove = useSelectionStore.getState().toast?.undo;
  expect(undoRemove?.available()).toBe(true);
  act(() => {
    undoRemove!.run();
  });
  expect(screen.getByTestId("tape-card-042700")).toBeTruthy();

  fireEvent.click(screen.getByTestId("tape-edit-done"));
  expect(screen.getByTestId("tape-ghost-card")).toBeTruthy();
});

test("combined 보기 15:25 KRX 장후 동시호가에서 활성 NXT VI가 TapeCard의 VI 배지·배너로 가로채지 않고 정규장에는 VI로 표시한다", () => {
  vi.useFakeTimers();
  const at = (clock: string) => Date.parse(`2026-11-18T${clock}+09:00`) / 1000;
  useUiStore.setState((state) => ({ ...state, prefs: { ...state.prefs, venue: "combined" } }));
  const nxtVi = {
    symbol: "005930",
    market: "nxt" as const,
    active: true,
    direction: "down" as const,
    triggerPrice: 70_000,
    base: 70_500,
    triggeredAt: at("15:24:30"),
    releasedAt: null,
  };
  vi.spyOn(viBook, "get").mockImplementation((code, market) => (code === "005930" && market === "nxt" ? nxtVi : null));
  const at1525 = at("15:25:00");
  vi.setSystemTime(at1525 * 1000);
  feeds.set(
    "005930",
    makeBookFeed({
      lastPrice: 70_000,
      previousClose: 69_500,
      book: {
        phase: "live",
        view: {
          t: at1525,
          asks: [{ price: 70_100, quantity: 100, change: 0 }],
          bids: [{ price: 70_000, quantity: 200, change: 0 }],
          totalAsk: 100,
          totalBid: 200,
          expected: { price: 70_800, qty: 250 },
        },
      },
    }),
  );
  seedTapeMatrix(winId, { cols: "2", depth: "5", symbols: ["005930"] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("tape-badge-005930").textContent).toBe("예상");
  expect(screen.getByTestId("tape-expected-005930").textContent).toContain("예상체결");
  expect(screen.getByTestId("tape-expected-005930").textContent).not.toContain("VI 발동");
  unmount();

  const at1000 = at("10:00:00");
  vi.setSystemTime(at1000 * 1000);
  const nxtViRegular = { ...nxtVi, triggeredAt: at("09:59:30") };
  vi.mocked(viBook.get).mockImplementation((code, market) => (code === "005930" && market === "nxt" ? nxtViRegular : null));
  feeds.set(
    "005930",
    makeBookFeed({
      lastPrice: 70_000,
      previousClose: 69_500,
      book: {
        phase: "live",
        view: {
          t: at1000,
          asks: [{ price: 70_100, quantity: 100, change: 0 }],
          bids: [{ price: 70_000, quantity: 200, change: 0 }],
          totalAsk: 100,
          totalBid: 200,
          expected: { price: 70_800, qty: 250 },
        },
      },
    }),
  );
  render(
    <QueryClientProvider client={qc}>
      <TapeMatrixWindow id={winId} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("tape-badge-005930").textContent).toBe("VI");
  expect(screen.getByTestId("tape-expected-005930").textContent).toContain("VI 발동");
});
