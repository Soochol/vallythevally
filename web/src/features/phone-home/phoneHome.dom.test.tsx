// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { useAccountStore } from "../../stores/account";
import { useRealtimeStore } from "../../stores/realtime";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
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
      spark: [2630, 2640, 2650.12],
      prevClose: 2627.8,
    },
    {
      id: "kosdaq",
      symbol: "IDX:101",
      name: "코스닥",
      level: 850.5,
      changeRate: -0.3,
      direction: "down",
      spark: [854, 852, 850.5],
      prevClose: 853.1,
    },
    {
      id: "kospi200",
      symbol: "IDX:201",
      name: "코스피200",
      level: 381.52,
      changeRate: 0.92,
      direction: "up",
      spark: [378, 380, 381.52],
      prevClose: 378.0,
    },
    {
      id: "vkospi",
      symbol: null,
      name: "VKOSPI",
      level: 18.4,
      changeRate: -1.2,
      direction: "down",
      spark: [18.62, 18.4],
      prevClose: 18.62,
    },
  ],
  receivedAt: 1_794_186_000,
  phase: "regular",
  subjects: [
    { subject: "foreign", label: "외국인", valueEok: 12_480, direction: "up" },
    { subject: "institution", label: "기관", valueEok: 3_120, direction: "up" },
    { subject: "individual", label: "개인", valueEok: -15_600, direction: "down" },
    { subject: "program", label: "프로그램", valueEok: 1_930, direction: "up" },
  ],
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
  sectorTiles: [
    {
      id: "013",
      label: "전기전자",
      sublabel: "+2.10%",
      weight: 30_000,
      changeRate: 2.1,
      direction: "up",
    },
  ],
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
    onOpenChart: vi.fn(),
    onCloseChart: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onOpenMenu: vi.fn(),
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
      <MemoryRouter initialEntries={["/?tab=home"]}>
        <Routes>
          <Route
            path="/"
            element={
              <PhoneLiveProvider
                active={props.active}
                visible={props.liveActive}
                resumeCount={options.resumeCount ?? 0}
              >
                <WindowVisibleProvider value={props.liveActive}>
                  <PhoneHomeScreen {...props} />
                </WindowVisibleProvider>
              </PhoneLiveProvider>
            }
          />
          <Route path="/market" element={<div data-testid="market-route">시장 종합 페이지</div>} />
          <Route path="/heatmap" element={<div data-testid="heatmap-route">히트맵 페이지</div>} />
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
    loadedRevision: 0,
  });
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});

resetDomAfterEach();

afterEach(() => {
  window.localStorage.removeItem(HOME_SNAPSHOT_KEY);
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
  it("paints cached snapshot immediately, handles index/mover/tab/heatmap actions, and keeps copy neutral", () => {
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
      loadedRevision: 1,
    });

    const props = makeProps();
    const { container } = renderHome(props);

    const root = container.querySelector(".ph-home")!;
    expect(root.getAttribute("data-phone-home-hydrated")).toBe("cache");
    expect(Number(root.getAttribute("data-phone-home-subs"))).toBeLessThanOrEqual(12);
    expect(Number(root.getAttribute("data-phone-home-subs"))).toBe(4);

    expect(screen.getByText("2,650.12")).toBeTruthy();
    expect(screen.getByText("주체별 순매수")).toBeTruthy();
    expect(screen.queryByText("시장 폭")).toBeNull();
    expect(container.querySelector("[data-home-card='breadth']")).toBeNull();
    expect(container.querySelector(".ph-breadth-bar")).toBeNull();
    expect(container.querySelector("[data-home-card='flow']")).not.toBeNull();

    const cards = [...container.querySelectorAll<HTMLElement>("[data-home-card]")].map(
      (node) => node.getAttribute("data-home-card"),
    );
    expect(cards).toEqual(["watch", "indices", "flow", "sectors", "movers", "ranking"]);

    const watchCard = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    const indicesCard = container.querySelector<HTMLElement>("[data-home-card='indices']")!;
    const flowCard = container.querySelector<HTMLElement>("[data-home-card='flow']")!;
    const sectorsCard = container.querySelector<HTMLElement>("[data-home-card='sectors']")!;
    const moversCard = container.querySelector<HTMLElement>("[data-home-card='movers']")!;
    const rankingCard = container.querySelector<HTMLElement>("[data-home-card='ranking']")!;
    expect(rankingCard.hasAttribute("id")).toBe(false);

    expect(within(watchCard).getByText("SK하이닉스")).toBeTruthy();
    expect(within(moversCard).getByText("SK하이닉스")).toBeTruthy();
    expect(screen.getByText("5축 중 5 매수 · 비용 높음")).toBeTruthy();
    expect(screen.getByTestId("home-connection-badge").textContent).toBe("정규장");
    expect(root.textContent).not.toMatch(/키움|한투|점검|장애/);

    fireEvent.click(container.querySelector("[data-index-id='kospi']")!);
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "IDX:001",
      expect.objectContaining({
        context: expect.objectContaining({ previewName: "코스피", previewPrice: 2650.12 }),
      }),
    );

    expect(container.querySelector("[data-index-id='vkospi']")?.tagName).toBe("DIV");

    fireEvent.click(container.querySelector("[data-mover-symbol='000660']")!);
    expect(props.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewName: "SK하이닉스" }),
      }),
    );

    fireEvent.click(within(watchCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(props.onOpenScreen).toHaveBeenLastCalledWith("watch");

    fireEvent.click(within(flowCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(props.onOpenFlow).toHaveBeenCalledTimes(1);

    fireEvent.click(within(moversCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(props.onOpenScreen).toHaveBeenLastCalledWith("watch");

    fireEvent.click(within(rankingCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(props.onOpenScreen).toHaveBeenLastCalledWith("explore");

    fireEvent.click(within(sectorsCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(screen.getByTestId("heatmap-route")).toBeTruthy();
    expect(indicesCard).not.toBeNull();
  });

  it("시장 요약 모두 보기 ›는 /market으로 이동하고, 내 관심은 5종목으로 제한하며 로그아웃 시 숨긴다", () => {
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
      loadedRevision: 1,
    });

    const props = makeProps();
    const { container, unmount } = renderHome(props);
    const watchCard = container.querySelector<HTMLElement>("[data-home-card='watch']")!;
    expect(watchCard.querySelectorAll("[data-watch-symbol]")).toHaveLength(5);

    const indicesCard = container.querySelector<HTMLElement>("[data-home-card='indices']")!;
    fireEvent.click(within(indicesCard).getByRole("button", { name: "모두 보기 ›" }));
    expect(screen.getByTestId("market-route")).toBeTruthy();
    unmount();

    useAccountStore.setState({ status: { state: "signed_out" }, pushes: 1, loginFailure: null });
    const signedOutView = renderHome(makeProps());
    const cards = [...signedOutView.container.querySelectorAll<HTMLElement>("[data-home-card]")].map(
      (node) => node.getAttribute("data-home-card"),
    );
    expect(cards).toEqual(["indices", "flow", "sectors", "movers", "ranking"]);
  });

  it("shows empty state for an empty watchlist and drops live subscriptions to 0 when hidden", () => {
    const props = makeProps({ liveActive: false });
    const { container } = renderHome(props);

    const root = container.querySelector(".ph-home")!;
    expect(root.getAttribute("data-phone-home-subs")).toBe("0");
    const moversCard = container.querySelector<HTMLElement>("[data-home-card='movers']")!;
    expect(within(moversCard).getByText("관심종목이 비어 있습니다")).toBeTruthy();

    fireEvent.click(within(moversCard).getByRole("button", { name: "관심종목 열기" }));
    expect(props.onOpenScreen).toHaveBeenCalledWith("watch");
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
      loadedRevision: 1,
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
    const moverCard = liveView.container.querySelector("[data-mover-symbol='000660']");
    expect(moverCard).not.toBeNull();
    fireEvent.click(moverCard!);
    expect(liveProps.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewPrice: 214_500 }),
      }),
    );
    const persisted = readHomeSnapshot();
    expect(persisted?.movers[0]?.price).toBe(214_500);
  });

  it("F9: 숨김 시 /api/symbols를 조회하지 않고, /api/quotes 실패 시 캐시 movers 가격을 보존하며, 무캐시 리렌더에서 중복 저장하지 않는다", async () => {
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
      loadedRevision: 1,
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
    const moverCard = liveView.container.querySelector("[data-mover-symbol='000660']");
    expect(moverCard).not.toBeNull();
    fireEvent.click(moverCard!);
    expect(liveProps.onOpenStock).toHaveBeenCalledWith(
      "000660",
      expect.objectContaining({
        context: expect.objectContaining({ previewPrice: 214_500 }),
      }),
    );
  });

  it("F15: 홈 숨김 전환 시 movers 종목명이 코드로 덮어씌워지거나 localStorage 캐시를 오염시키지 않고 복귀 시에도 유지된다", async () => {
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
      loadedRevision: 1,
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
              { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, amount: 214_500_000_000 },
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

    const moversCard = () => view.container.querySelector<HTMLElement>("[data-home-card='movers']")!;

    await waitFor(() => {
      expect(within(moversCard()).getByText("SK하이닉스")).toBeTruthy();
      expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");
    });

    const hiddenProps = makeProps({ active: false, liveActive: false });
    view.rerender(homeElement(hiddenProps, { queryClient }));

    expect(within(moversCard()).getByText("SK하이닉스")).toBeTruthy();
    expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");

    view.rerender(homeElement(liveProps, { queryClient }));

    expect(within(moversCard()).getByText("SK하이닉스")).toBeTruthy();
    expect(readHomeSnapshot()?.movers[0]?.name).toBe("SK하이닉스");
  });

  it("F25: 홈 숨김(liveGate=false) 중 관심종목 전체 삭제 시 숨김 DOM에서 직전 mover가 즉시 제거된다", async () => {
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
      loadedRevision: 1,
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
                { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, amount: 214_500_000_000 },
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

    const moversCard = () => view.container.querySelector<HTMLElement>("[data-home-card='movers']")!;

    await waitFor(() => {
      expect(within(moversCard()).getByText("SK하이닉스")).toBeTruthy();
    });

    const hiddenProps = makeProps({ active: false, liveActive: false });
    view.rerender(homeElement(hiddenProps, { queryClient }));

    expect(within(moversCard()).getByText("SK하이닉스")).toBeTruthy();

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
      loadedRevision: 2,
    });

    await waitFor(() => {
      expect(within(moversCard()).queryByText("SK하이닉스")).toBeNull();
    });
  });

  it("F26: 숨김 중 관심종목 추가 후 복귀 시 새 quotes·symbolInfos 완료 전 localStorage에 raw 코드·price:null이 기록되거나 구가격으로 되감기지 않는다", async () => {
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
        loadedRevision: 1,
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
                        { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, amount: 214_500_000_000 },
                        { symbol: "005930", price: 72_000, change: 1_000, changeRate: 1.41, volume: 2_000_000, amount: 144_000_000_000 },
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
                  { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, amount: 214_500_000_000 },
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
        loadedRevision: 2,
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
      loadedRevision: 1,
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
                { symbol: "000660", price: 214_500, change: 6_500, changeRate: 3.12, volume: 1_000_000, amount: 214_500_000_000 },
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

    const moversCard = () => view.container.querySelector<HTMLElement>("[data-home-card='movers']")!;

    await waitFor(() => {
      expect(within(moversCard()).getByText("+3.12%")).toBeTruthy();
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
      loadedRevision: 2,
    });

    view.rerender(homeElement(liveProps, { queryClient }));

    await waitFor(() => {
      expect(within(moversCard()).getByText("삼성전자")).toBeTruthy();
      expect(within(moversCard()).getByText("+1.50%")).toBeTruthy();
    });
  });

  it("공개 모드에서는 /api/quotes를 처음 한 번만 부르고 60초 뒤에 다시 폴링하지 않는다", async () => {
    vi.useFakeTimers();
    try {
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
        loadedRevision: 1,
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
