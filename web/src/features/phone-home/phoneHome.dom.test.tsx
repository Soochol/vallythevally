// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RankingPage } from "../../api/generated/RankingPage";
import * as rankingsApi from "../../api/rankings";
import { useServerModeStore } from "../../api/serverMode";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { quoteBook, useRealtimeStore } from "../../stores/realtime";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneHeaderSlotsProvider } from "../phone-shell/headerPortal";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { PhoneLiveProvider } from "../phone-shell/usePhoneVisibility";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { HOME_SNAPSHOT_KEY, readHomeSnapshot, writeHomeSnapshot } from "./cache";
import PhoneHomeScreen from "./screen";
import type { HomeSnapshot } from "./types";

const CACHED_SNAPSHOT: HomeSnapshot = {
  version: 1,
  savedAt: 1_794_186_000_000,
  indices: [
    {
      id: "kospi",
      symbol: "IDX:001",
      name: "코스피",
      level: 2650.12,
      changeRate: 0.85,
      direction: "up",
    },
    {
      id: "kosdaq",
      symbol: "IDX:101",
      name: "코스닥",
      level: 850.5,
      changeRate: -0.3,
      direction: "down",
    },
  ],
  phase: "regular",
  movers: [
    {
      symbol: "000660",
      name: "SK하이닉스",
      price: 214_500,
      changeRate: 1.66,
      direction: "up",
      axes: [
        { key: "whale", label: "고래", direction: "up", strength: 0.9 },
        { key: "program", label: "프로그램", direction: "up", strength: 0.8 },
        { key: "broker", label: "외국계 창구", direction: "up", strength: 0.7 },
        { key: "etf", label: "기관 · ETF", direction: "up", strength: 0.6 },
        { key: "pressure", label: "체결 압력", direction: "up", strength: 0.7 },
      ],
      evidenceText: "고래 +38억 · 프로그램 +12억 · 창구 3일 매수",
      consensusSummary: "5축 중 5 매수 · 비용 높음",
      costTier: "high",
      crossConfirmed: true,
    },
  ],
};

const SAMPLE_RANK_PAGE: RankingPage = {
  rows: Array.from({ length: 7 }, (_, index) => ({
    rank: index + 1,
    code: index === 0 ? "005930" : index === 1 ? "000660" : String(200_000 + index),
    name: index === 0 ? "삼성전자" : index === 1 ? "SK하이닉스" : `종목 ${index + 1}`,
    listed: true,
    price: 70_000 + index * 1_000,
    changeRate: index % 2 === 0 ? 1.5 : -0.8,
    figures: {
      kind: "tradeAmount",
      tradeAmount: (1_000 - index * 100) * 100_000_000,
      volume: 500_000,
      placesGained: 0,
    },
  })),
  pages: 1,
  end: true,
  limited: false,
  hidden: 0,
  fetchedAt: Math.floor(Date.now() / 1000) - 5,
  source: "kiwoom",
};

function makeProps(overrides: Partial<PhoneScreenProps> = {}): PhoneScreenProps {
  return {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement | null>(),
    symbol: "005930",
    section: null,
    stockContext: null,
    onOpenStock: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
}

function homeElement(
  props: PhoneScreenProps,
  options: { readonly resumeCount?: number; readonly queryClient: QueryClient },
) {
  return (
    <QueryClientProvider client={options.queryClient}>
      <MemoryRouter initialEntries={["/?screen=home"]}>
        <Routes>
          <Route
            path="/"
            element={
              <PhoneHeaderSlotsProvider>
                <PhoneShellHeader showBrand onOpenSearch={props.onOpenSearch} />
                <PhoneLiveProvider
                  active={props.active}
                  visible={props.liveActive}
                  resumeCount={options.resumeCount ?? 0}
                >
                  <WindowVisibleProvider value={props.liveActive}>
                    <PhoneHomeScreen {...props} />
                  </WindowVisibleProvider>
                </PhoneLiveProvider>
              </PhoneHeaderSlotsProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderHome(
  props: PhoneScreenProps,
  options: { readonly resumeCount?: number; readonly queryClient?: QueryClient } = {},
) {
  const queryClient =
    options.queryClient
    ?? new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

  return render(homeElement(props, { resumeCount: options.resumeCount, queryClient }));
}

beforeEach(() => {
  installDomShims();
  window.localStorage.removeItem(HOME_SNAPSHOT_KEY);
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useRealtimeStore.setState({
    connection: { socket: "open", status: { realtime: "live", since: 1_794_186_000, backfilling: false } },
  });
  usePersistStore.setState({ phase: { kind: "ready" } });
  useWatchlistStore.setState({
    lists: [
      {
        id: FIRST_WATCHLIST_ID,
        name: "기본",
        symbols: [],
        groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: [] }],
      },
    ],
    revision: 0,
  });
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.spyOn(rankingsApi, "fetchRanking").mockResolvedValue(SAMPLE_RANK_PAGE);
});

resetDomAfterEach();

afterEach(() => {
  window.localStorage.removeItem(HOME_SNAPSHOT_KEY);
  vi.restoreAllMocks();
});

const MOCK_INDEX_CARD = {
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_100, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "IDX:001",
      name: "코스피",
      level: 2660,
      changeRate: 1.1,
      breadth: { rising: 500, flat: 50, falling: 300 },
      tradeValueEok: 100_000,
      volatility: null,
    },
  },
  investors: { status: "unavailable", reason: "none" },
};

describe("PhoneHomeScreen DOM behavior", () => {
  it("paints cached snapshot, switches kospi/kosdaq, merges watch+movers with PhoneStockRow, and renders 5-row ranking preview", async () => {
    writeHomeSnapshot(CACHED_SNAPSHOT);
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    const props = makeProps();
    const { container } = renderHome(props);


    const root = container.querySelector(".ph-home")!;
    expect(root.getAttribute("data-phone-home-hydrated")).toBe("cache");
    expect(Number(root.getAttribute("data-phone-home-subs"))).toBeLessThanOrEqual(12);
    expect(Number(root.getAttribute("data-phone-home-subs"))).toBe(3);

    const cards = [...container.querySelectorAll<HTMLElement>("[data-home-card]")].map(
      (node) => node.getAttribute("data-home-card"),
    );
    expect(cards).toEqual(["river", "watch", "ranking"]);
    expect(container.querySelector("[data-home-card='movers']")).toBeNull();

    expect(screen.getByTestId("home-connection-badge").textContent).toBe("정규장");
    expect(root.textContent).not.toMatch(/키움|한투|점검|장애/);

    const indexTabs = screen.getByRole("group", { name: "지수 선택" });
    const kospiBtn = within(indexTabs).getByRole("button", { name: "코스피" });
    const kosdaqBtn = within(indexTabs).getByRole("button", { name: "코스닥" });
    expect(kospiBtn.getAttribute("aria-pressed")).toBe("true");
    expect(kosdaqBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("home-index-chart").textContent).toContain("2,650.12");

    const watchSection = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    const watchRow = watchSection.querySelector<HTMLElement>("[data-watch-symbol='000660']")!;
    expect(watchRow.className).toContain("phone-stock-row");
    expect(watchRow.getAttribute("data-cross-confirmed")).toBe("true");
    expect(watchRow.textContent).toContain("SK하이닉스");
    expect(watchRow.textContent).toContain("5축 모두 매수");

    fireEvent.click(watchRow);
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewName: "SK하이닉스" }),
      }),
    );

    fireEvent.click(screen.getByTestId("home-index-chart"));
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "IDX:001",
      expect.objectContaining({
        context: expect.objectContaining({ previewName: "코스피", previewPrice: 2650.12 }),
      }),
    );

    fireEvent.click(kosdaqBtn);
    expect(kosdaqBtn.getAttribute("aria-pressed")).toBe("true");
    expect(kospiBtn.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("[data-home-card='river']")?.getAttribute("aria-label")).toBe("코스닥 돈의 흐름");
    expect(screen.getByTestId("home-index-chart").textContent).toContain("850.50");

    fireEvent.click(screen.getByTestId("home-index-chart"));
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "IDX:101",
      expect.objectContaining({
        context: expect.objectContaining({ previewName: "코스닥", previewPrice: 850.5 }),
      }),
    );

    const rankingSection = container.querySelector<HTMLElement>("[data-home-card='ranking']")!;
    await waitFor(() => {
      expect(rankingSection.querySelectorAll("[data-home-rank-symbol]")).toHaveLength(5);
    });
    const firstRankRow = rankingSection.querySelector<HTMLElement>("[data-home-rank-symbol='005930']")!;
    expect(firstRankRow.className).toContain("phone-rank-row");
    expect(firstRankRow.textContent).toContain("1,000억");

    fireEvent.click(within(watchSection).getByRole("button", { name: "내 관심 모두 보기" }));
    expect(props.onOpenScreen).toHaveBeenLastCalledWith("watch");

    fireEvent.click(within(rankingSection).getByRole("button", { name: "모두 보기 ›" }));
    expect(props.onOpenScreen).toHaveBeenLastCalledWith("rank");
  });

  it("내 관심은 5종목으로 제한하며 로그아웃 시 숨긴다", () => {
    const sevenSymbols = ["005930", "000660", "035420", "051910", "028260", "005380", "000270"];
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: sevenSymbols,
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: sevenSymbols }],
        },
      ],
      revision: 1,
    });

    const props = makeProps();
    const { container, unmount } = renderHome(props);
    const watchSection = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    expect(watchSection.querySelectorAll("[data-watch-symbol]")).toHaveLength(5);
    expect(within(watchSection).getByRole("button", { name: "내 관심 모두 보기" }).textContent).toBe("7종목 ›");

    unmount();

    useAccountStore.setState({ status: { state: "signed_out" }, pushes: 1, loginFailure: null });
    const signedOutView = renderHome(makeProps());
    const cards = [...signedOutView.container.querySelectorAll<HTMLElement>("[data-home-card]")].map(
      (node) => node.getAttribute("data-home-card"),
    );
    expect(cards).toEqual(["river", "ranking"]);
  });

  it("shows empty state for an empty watchlist and drops live subscriptions to 0 when hidden", () => {
    const props = makeProps({ liveActive: false });
    const { container } = renderHome(props);

    const root = container.querySelector(".ph-home")!;
    expect(root.getAttribute("data-phone-home-subs")).toBe("0");
    const watchSection = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    expect(within(watchSection).getByText("관심종목이 비어 있습니다")).toBeTruthy();

    fireEvent.click(within(watchSection).getByRole("button", { name: "관심종목 열기" }));
    expect(props.onOpenScreen).toHaveBeenCalledWith("watch");
  });

  it("관심종목을 아직 읽는 중이면 비어 있다고 하지 않고, 다 읽으면 빈 안내로 바꾼다", () => {
    usePersistStore.setState({ phase: { kind: "restoring" } });
    const { container } = renderHome(makeProps({ liveActive: false }));
    const watchSection = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    expect(within(watchSection).getByText("관심종목을 불러오는 중입니다")).toBeTruthy();
    expect(within(watchSection).queryByText("관심종목이 비어 있습니다")).toBeNull();

    act(() => usePersistStore.getState().setPhase({ kind: "ready" }));
    expect(within(watchSection).getByText("관심종목이 비어 있습니다")).toBeTruthy();
    expect(within(watchSection).queryByText("관심종목을 불러오는 중입니다")).toBeNull();
  });

  it("관심종목을 읽지 못했으면 저장본이 있어도 없어도 그렇게 알린다", () => {
    usePersistStore.setState({ phase: { kind: "offline", message: "" } });
    const { container } = renderHome(makeProps({ liveActive: false }));
    const watchSection = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    expect(within(watchSection).getByText("관심종목을 불러오지 못했습니다")).toBeTruthy();
    expect(within(watchSection).getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(within(watchSection).queryByText("관심종목을 불러오는 중입니다")).toBeNull();
    expect(within(watchSection).queryByText("관심종목이 비어 있습니다")).toBeNull();
  });

  it("stops market-overview polling when liveActive becomes false even while active stays true", () => {
    const fetchMock = vi.fn((_input: unknown) => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    renderHome(makeProps({ active: true, liveActive: false }));
    const overviewCallsWhenHidden = fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/market-overview/"));
    expect(overviewCallsWhenHidden).toHaveLength(0);

    renderHome(makeProps({ active: true, liveActive: true }));
    const overviewCallsWhenLive = fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/market-overview/"));
    expect(overviewCallsWhenLive.length).toBeGreaterThan(0);
  });

  it("관심종목 줄은 예상체결가에 *를 붙이고, 종목 화면과 저장본에는 마지막 체결가를 넘긴다", async () => {
    useWatchlistStore.setState({
      lists: [{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }] }],
      revision: 1,
    });
    const traded = { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, t: 1_794_186_000, source: "realtime" as const, venue: "combined" as const };
    const watched = { quote: { ...traded, price: 220_000, change: 12_000, changeRate: 5.77, source: "expected" as const }, limited: false, stale: false, lastTrade: traded };
    vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "get").mockImplementation((code) => (code === "000660" ? watched : { quote: undefined, limited: false, stale: false }));
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
        if (url.includes("/api/symbols")) return json({ code: "000660", name: "SK하이닉스", market: "kospi", kind: "stock" });
        if (url.includes("/api/quotes")) return json([{ ...traded, price: 200_000, change: -8_000, changeRate: -3.85, source: "polled" }]);
        if (url.includes("/api/market-overview/index")) return json(MOCK_INDEX_CARD);
        return new Promise<Response>(() => {});
      }),
    );
    const props = makeProps();
    const { container } = renderHome(props);
    const row = container.querySelector<HTMLElement>("[data-watch-symbol='000660']")!;
    await waitFor(() => expect(row.querySelector(".phone-stock-row-price")?.textContent).toBe("220,000* 예상체결"));
    fireEvent.click(row);
    expect(props.onOpenStock).toHaveBeenCalledWith("000660", { context: expect.objectContaining({ previewPrice: 214_500, previewChangeRate: 3.12 }) });
    await waitFor(() => expect(readHomeSnapshot()?.movers[0]?.price).toBe(214_500));
  });

  it("F19: liveActive=false일 때 quotes·micro 조회를 막고, streaks가 quotes보다 먼저 와도 캐시된 movers 가격을 null로 덮어쓰지 않는다", async () => {
    writeHomeSnapshot(CACHED_SNAPSHOT);
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    const fetchMock = vi.fn((input: unknown) => {
      const url = String(input);
      if (url.includes("/api/market-overview/streaks")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              buying: { status: "ok", value: { rows: [] } },
              selling: { status: "ok", value: { rows: [] } },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/market-overview/index")) {
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
        );
      }
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const hiddenView = renderHome(makeProps({ active: true, liveActive: false }));
    const hiddenCalls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(hiddenCalls.some((u) => u.includes("/api/quotes") || u.includes("/api/micro"))).toBe(false);
    hiddenView.unmount();

    fetchMock.mockClear();
    const liveProps = makeProps({ active: true, liveActive: true });
    const liveView = renderHome(liveProps);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/market-overview/index"))).toBe(true);
    });
    const watchRow = liveView.container.querySelector("[data-watch-symbol='000660']");
    expect(watchRow).not.toBeNull();
    fireEvent.click(watchRow!);
    expect(liveProps.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewPrice: 214_500 }),
      }),
    );
    const persisted = readHomeSnapshot();
    expect(persisted?.movers[0]?.price).toBe(214_500);
  });

  it("F9: 숨김 시 /api/symbols를 조회하지 않고, /api/quotes 실패 시 캐시 movers 가격을 보존한다", async () => {
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    const fetchMock = vi.fn((input: unknown) => {
      const url = String(input);
      if (url.includes("/api/quotes")) {
        return Promise.resolve(new Response(JSON.stringify({ error: "fail" }), { status: 500 }));
      }
      if (url.includes("/api/market-overview/index")) {
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
        );
      }
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const hiddenView = renderHome(makeProps({ active: true, liveActive: false }));
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/symbols"))).toBe(false);
    hiddenView.unmount();

    writeHomeSnapshot(CACHED_SNAPSHOT);
    const liveProps = makeProps({ active: true, liveActive: true });
    const liveView = renderHome(liveProps);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/quotes"))).toBe(true);
    });
    const watchRow = liveView.container.querySelector("[data-watch-symbol='000660']");
    expect(watchRow).not.toBeNull();
    fireEvent.click(watchRow!);
    expect(liveProps.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewPrice: 214_500 }),
      }),
    );
  });

  it("F15: 홈 숨김 전환 시 관심 종목명과 HorizontalCandle이 유지되고 캐시를 오염시키지 않는다", async () => {
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    const fetchMock = vi.fn((input: unknown) => {
      const url = String(input);
      if (url.includes("/api/symbols/000660")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/quotes")) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                symbol: "000660",
                price: 214_500,
                change: 6_500,
                changeRate: 3.12,
                volume: 1_000_000,
                tradedMillionWon: 864_000,
                open: 209_500,
                high: 216_000,
                low: 208_500,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/market-overview/index")) {
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
        );
      }
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const liveProps = makeProps({ active: true, liveActive: true });
    const view = renderHome(liveProps, { queryClient });

    const watchSection = () => view.container.querySelector<HTMLElement>("[data-home-card='watch']")!;

    await waitFor(() => {
      expect(within(watchSection()).getByText("SK하이닉스")).toBeTruthy();
      expect(watchSection().querySelector("[data-horizontal-candle]")).not.toBeNull();
      expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");
    });

    const hiddenProps = makeProps({ active: false, liveActive: false });
    view.rerender(homeElement(hiddenProps, { queryClient }));

    expect(within(watchSection()).getByText("SK하이닉스")).toBeTruthy();
    expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");

    view.rerender(homeElement(liveProps, { queryClient }));

    expect(within(watchSection()).getByText("SK하이닉스")).toBeTruthy();
    expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");
  });

  it("F25: 홈 숨김(liveGate=false) 중 관심종목 전체 삭제 시 숨김 DOM에서 직전 종목이 즉시 제거된다", async () => {
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const url = String(input);
        if (url.includes("/api/symbols/000660")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/quotes")) {
          return Promise.resolve(
            new Response(
              JSON.stringify([
                { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000 },
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/market-overview/index")) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
          );
        }
        return new Promise<Response>(() => {});
      }),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const liveProps = makeProps({ active: true, liveActive: true });
    const view = renderHome(liveProps, { queryClient });

    const watchSection = () => view.container.querySelector<HTMLElement>("[data-home-card='watch']")!;

    await waitFor(() => {
      expect(within(watchSection()).getByText("SK하이닉스")).toBeTruthy();
    });

    const hiddenProps = makeProps({ active: false, liveActive: false });
    view.rerender(homeElement(hiddenProps, { queryClient }));

    expect(within(watchSection()).getByText("SK하이닉스")).toBeTruthy();

    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: [],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: [] }],
        },
      ],
      revision: 2,
    });

    await waitFor(() => {
      expect(within(watchSection()).queryByText("SK하이닉스")).toBeNull();
    });
  });

  it("F26: 숨김 중 관심종목 추가 후 복귀 시 새 quotes·symbolInfos 완료 전 localStorage에 raw 코드·price:null이 기록되거나 구가격으로 되감기지 않는다", async () => {
    vi.spyOn(rankingsApi, "fetchRanking").mockImplementation(() => new Promise<RankingPage>(() => {}));
    const runScenario = async (seedCache: boolean) => {
      window.localStorage.removeItem(HOME_SNAPSHOT_KEY);
      if (seedCache) {
        writeHomeSnapshot({
          ...CACHED_SNAPSHOT,
          movers: [{ ...CACHED_SNAPSHOT.movers[0]!, price: 200_000 }],
        });
      }
      useWatchlistStore.setState({
        lists: [
          {
            id: FIRST_WATCHLIST_ID,
            name: "기본",
            symbols: ["000660"],
            groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
          },
        ],
        revision: 1,
      });

      let holdAdded = false;
      const resolvers: Array<() => void> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((input: unknown) => {
          const url = String(input);
          if (url.includes("/api/symbols/000660")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
          }
          if (url.includes("/api/symbols/005930")) {
            if (holdAdded) {
              return new Promise<Response>((resolve) => {
                resolvers.push(() =>
                  resolve(
                    new Response(
                      JSON.stringify({ code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true }),
                      { status: 200, headers: { "Content-Type": "application/json" } },
                    ),
                  ),
                );
              });
            }
          }
          if (url.includes("/api/quotes")) {
            if (holdAdded) {
              return new Promise<Response>((resolve) => {
                resolvers.push(() =>
                  resolve(
                    new Response(
                      JSON.stringify([
                        { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000 },
                        { symbol: "005930", price: 72_000, change: 1_000, changeRate: 1.41, volume: 2_000_000 },
                      ]),
                      { status: 200, headers: { "Content-Type": "application/json" } },
                    ),
                  ),
                );
              });
            }
            return Promise.resolve(
              new Response(
                JSON.stringify([
                  { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000 },
                ]),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
          }
          if (url.includes("/api/market-overview/index")) {
            return Promise.resolve(
              new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
            );
          }
          return new Promise<Response>(() => {});
        }),
      );

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const liveProps = makeProps({ active: true, liveActive: true });
      const view = renderHome(liveProps, { queryClient });

      await waitFor(() => {
        expect(readHomeSnapshot()?.movers[0]?.price).toBe(214_500);
      });

      const hiddenProps = makeProps({ active: false, liveActive: false });
      view.rerender(homeElement(hiddenProps, { queryClient }));

      holdAdded = true;
      useWatchlistStore.setState({
        lists: [
          {
            id: FIRST_WATCHLIST_ID,
            name: "기본",
            symbols: ["000660", "005930"],
            groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "005930"] }],
          },
        ],
        revision: 2,
      });

      view.rerender(homeElement(liveProps, { queryClient }));

      const pendingSnapshot = readHomeSnapshot();
      expect(pendingSnapshot?.movers.some((m) => m.price === null || m.name === m.symbol)).toBe(false);
      expect(pendingSnapshot?.movers.find((m) => m.symbol === "000660")?.price).toBe(214_500);

      for (const resolve of resolvers) resolve();
      await waitFor(() => {
        const settled = readHomeSnapshot();
        expect(settled?.movers.find((m) => m.symbol === "005930")?.name).toBe("삼성전자");
        expect(settled?.movers.find((m) => m.symbol === "005930")?.price).toBe(72_000);
      });

      view.unmount();
    };

    await runScenario(false);
    await runScenario(true);
  });

  it("F4: 000660으로 정착 후 숨김 중 관심종목을 cachedSnapshot에 있는 005930으로 교체해 복귀하면 /api/quotes 보류 중에도 캐시 등락률(+1.50%)을 유지한다", async () => {
    writeHomeSnapshot({
      ...CACHED_SNAPSHOT,
      movers: [
        {
          ...CACHED_SNAPSHOT.movers[0]!,
          symbol: "005930",
          name: "삼성전자",
          price: 72_000,
          changeRate: 1.5,
          direction: "up",
        },
        CACHED_SNAPSHOT.movers[0]!,
      ],
    });
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["000660"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
        },
      ],
      revision: 1,
    });

    let holdReplaced = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const url = String(input);
        if (url.includes("/api/symbols/000660")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/symbols/005930")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/quotes")) {
          if (holdReplaced) {
            return new Promise<Response>(() => {});
          }
          return Promise.resolve(
            new Response(
              JSON.stringify([
                { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000 },
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url.includes("/api/market-overview/index")) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_INDEX_CARD), { status: 200, headers: { "Content-Type": "application/json" } }),
          );
        }
        return new Promise<Response>(() => {});
      }),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const liveProps = makeProps({ active: true, liveActive: true });
    const view = renderHome(liveProps, { queryClient });

    const watchSection = () => view.container.querySelector<HTMLElement>("[data-home-card='watch']")!;

    await waitFor(() => {
      expect(within(watchSection()).getByText("+3.12%")).toBeTruthy();
    });

    const hiddenProps = makeProps({ active: false, liveActive: false });
    view.rerender(homeElement(hiddenProps, { queryClient }));

    holdReplaced = true;
    useWatchlistStore.setState({
      lists: [
        {
          id: FIRST_WATCHLIST_ID,
          name: "기본",
          symbols: ["005930"],
          groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["005930"] }],
        },
      ],
      revision: 2,
    });

    view.rerender(homeElement(liveProps, { queryClient }));

    await waitFor(() => {
      expect(within(watchSection()).getByText("삼성전자")).toBeTruthy();
      expect(within(watchSection()).getByText("+1.50%")).toBeTruthy();
    });
  });

  it("공개 모드에서는 /api/quotes를 처음 한 번만 부르고 60초 뒤에 다시 폴링하지 않는다", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(rankingsApi, "fetchRanking").mockImplementation(() => new Promise<RankingPage>(() => {}));
      useServerModeStore.setState({ kind: "public", marketClosedToday: null });
      useWatchlistStore.setState({
        lists: [
          {
            id: FIRST_WATCHLIST_ID,
            name: "기본",
            symbols: ["005930"],
            groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["005930"] }],
          },
        ],
        revision: 1,
      });

      let quoteFetches = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: unknown) => {
          const url = String(input);
          if (url.includes("/api/quotes")) {
            quoteFetches += 1;
            const parsed = new URL(url, "http://localhost");
            const codes = (parsed.searchParams.get("symbols") ?? "005930").split(",").filter(Boolean);
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  codes.map((symbol) => ({
                    symbol,
                    price: symbol === "005930" ? 72_000 : 2_650,
                    change: 1_000,
                    changeRate: 1.41,
                    volume: 1_000_000,
                    t: 1_794_186_000,
                    source: "polled",
                    venue: symbol.startsWith("IDX:") ? null : "combined",
                  })),
                ),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
          }
          if (url.includes("/api/symbols/005930")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
          }
          return new Promise<Response>(() => {});
        }),
      );

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = renderHome(makeProps({ active: true, liveActive: true }), { queryClient });

      await vi.advanceTimersByTimeAsync(1_000);
      const initialFetches = quoteFetches;
      expect(initialFetches).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(125_000);
      expect(quoteFetches).toBe(initialFetches);

      useServerModeStore.setState({ kind: "local", marketClosedToday: null });
      useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
      await vi.advanceTimersByTimeAsync(65_000);
      expect(quoteFetches).toBeGreaterThan(initialFetches);

      view.unmount();
      queryClient.clear();
    } finally {
      vi.useRealTimers();
    }
  });
});
