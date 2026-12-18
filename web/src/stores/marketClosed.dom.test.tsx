// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Market } from "../api/generated/Market";
import type { MarketOverviewIndexCard } from "../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../api/generated/MarketOverviewPhase";
import { useServerModeStore } from "../api/serverMode";
import { startServerModeMidnightRefresh } from "../session/serverModeLoad";
import { useKiwoomLinkStore } from "./kiwoomLink";
import { useRealtimeStore } from "./realtime";
import { useServerClock } from "../api/serverClock";
import { errorResponse, stubFetch } from "../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { DataAgeNote, STALE_NOTE } from "../features/data-age/DataAgeNote";
import { MarketPage, resolveMarketFreshnessView } from "../features/market-page/MarketPage";
import { Freshness } from "../features/pages/Freshness";
import { PageFrame } from "../features/pages/PageFrame";
import { setPageSlot } from "../features/pages/pageSlot";
import { TopbarClock } from "../features/topbar/TopbarClock";
import { resolveServerClosedToday } from "./marketClosed";

const OTHER_MARKET_CARDS = /^\/api\/(bars|market-overview\/(?!index$))/;
const stubMarketFetch = (handler: Parameters<typeof stubFetch>[0]) =>
  stubFetch((call) => (OTHER_MARKET_CARDS.test(call.pathname) ? errorResponse("unavailable", { code: "unavailable", status: 503 }) : handler(call)));

const kstSec = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
const renderWithQuery = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return {
    ...view,
    client,
    rerenderWithQuery: (next: ReactElement) => view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>),
  };
};

function makeIndexCard(market: Market, phase: MarketOverviewPhase, receivedAt: number | null): MarketOverviewIndexCard {
  return {
    context: { market, source: "kiwoom", phase, receivedAt },
    index: {
      status: "ok",
      value: {
        code: market === "kospi" ? "001" : "101",
        name: market === "kospi" ? "코스피" : "코스닥",
        level: 2500,
        changeRate: 0.4,
        breadth: { rising: 400, flat: 50, falling: 350, upperLimit: 2, lowerLimit: 0 },
        tradeValueEok: 80_000,
        volatility: null,
      },
    },
  };
}

function installMarketPageShims(initialWide = true) {
  installDomShims();
  let wide = initialWide;
  const wideListeners = new Set<() => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class IntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => {
    const isWide = query.includes("80rem");
    return {
      get matches() {
        return isWide ? wide : query.includes("min-width") || query.includes("width >=");
      },
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_type: string, listener: () => void) => {
        if (isWide) wideListeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        if (isWide) wideListeners.delete(listener);
      },
      dispatchEvent: () => false,
    };
  });
  return {
    setWide(next: boolean) {
      wide = next;
      for (const listener of wideListeners) listener();
    },
  };
}

function renderMarketPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/market"]}>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <TopbarClock />
        <MarketPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  vi.useFakeTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useRealtimeStore.setState({ connection: { socket: "closed" } });
  useKiwoomLinkStore.setState({ status: null, source: null });
});

afterEach(() => {
  setPageSlot(null);
  vi.useRealTimers();
});

resetDomAfterEach();

describe("F3·F14: 서버 휴장 판정 단일화 및 자정 재조회", () => {
  test("WS 값이 있으면 serverMode보다 우선하고, 없으면 serverMode의 명시적 bool을 그대로 따른다", () => {
    expect(resolveServerClosedToday(false, true)).toBe(false);
    expect(resolveServerClosedToday(true, false)).toBe(true);
    expect(resolveServerClosedToday(undefined, true)).toBe(true);
    expect(resolveServerClosedToday(undefined, false)).toBe(false);
    expect(resolveServerClosedToday(undefined, null)).toBeUndefined();
  });

  test("자정 넘어 영업일에 WS가 marketClosedToday=false를 내리면 DataAgeNote·Freshness 지연 경고가 정상 동작한다", () => {
    const monMs = Date.parse("2026-12-07T09:10:00+09:00");
    vi.setSystemTime(monMs);
    const monSec = Math.floor(monMs / 1000);
    useServerModeStore.setState({ kind: "local", marketClosedToday: true });
    useRealtimeStore.setState({
      connection: { socket: "open", status: { realtime: "live", since: monSec, backfilling: false, marketClosedToday: false } },
    });

    render(
      <>
        <DataAgeNote recordedAt={monSec - 600} cadence="marketOverview" />
        <Freshness source={{ clock: { receivedAt: monSec - 120 }, content: <span>정규장</span> }} />
      </>,
    );
    expect(screen.getByTestId("data-age").textContent).toContain(STALE_NOTE);
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("F14: 공개 모드 탭이 KST 자정을 넘어 평일 공휴일에 진입하면 server-mode 재조회 후 휴장을 유지하고 phase=closed를 정규장으로 덮어쓰지 않는다", async () => {
    const sun235950 = Date.parse("2026-11-08T23:59:50+09:00");
    vi.setSystemTime(sun235950);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    const stop = startServerModeMidnightRefresh(async () => ({ mode: "public", marketClosedToday: true }));
    try {
      const { rerenderWithQuery } = renderWithQuery(
        <>
          <TopbarClock />
        </>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(useServerModeStore.getState().marketClosedToday).toBe(true);

      const holiday1000 = kstSec("2026-11-09T10:00:00");
      vi.setSystemTime(holiday1000 * 1000);
      rerenderWithQuery(
        <>
          <TopbarClock />
        </>,
      );
      expect(screen.getByTestId("topbar-clock").textContent).toContain("휴장");

      const fridayClose = kstSec("2026-11-06T19:59:47");
      const closedResolved = { phase: "closed" as const, receivedAt: fridayClose, failed: false };
      expect(resolveMarketFreshnessView(closedResolved, holiday1000, true)).toEqual({
        kind: "closed",
        text: "휴장 · 11/06 마감 기준",
      });
      expect(resolveMarketFreshnessView(closedResolved, holiday1000, undefined)).toEqual({
        kind: "closed",
        text: "장 마감 · 11/06 마감 기준",
      });
    } finally {
      stop();
    }
  });
});

describe("F14·F11: 주말 open override(스냅샷 전·금요일 시각·20시 이후)와 초기 로딩", () => {
  test("주말 open override(marketClosedToday=false)는 스냅샷 전과 금요일 시각에서도 정규장/ok·지연 경고를 정상 표시한다", () => {
    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    const satSec = Math.floor(satMs / 1000);
    const fridayClose = kstSec("2026-11-06T19:59:47");
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    expect(resolveMarketFreshnessView({ phase: null, receivedAt: null, failed: false }, satSec, false)).toEqual({
      kind: "empty",
      failed: false,
    });
    expect(resolveMarketFreshnessView({ phase: "regular", receivedAt: fridayClose, failed: false }, satSec, false)).toEqual({
      kind: "live",
      phase: "regular",
      sessionLabel: "정규장",
      receivedAt: fridayClose,
    });

    renderWithQuery(
      <>
        <TopbarClock />
        <Freshness source={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }} />
      </>,
    );
    expect(screen.getByTestId("topbar-clock").textContent).toContain("정규장");
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("주말 open override에서 20:00 이후에는 휴장이 아니라 장 마감으로 표시한다", () => {
    const sat2005Ms = Date.parse("2026-11-07T20:05:00+09:00");
    vi.setSystemTime(sat2005Ms);
    const sat2005Sec = Math.floor(sat2005Ms / 1000);
    const satClose = kstSec("2026-11-07T19:59:47");
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    expect(resolveMarketFreshnessView({ phase: "closed", receivedAt: satClose, failed: false }, sat2005Sec, false)).toEqual({
      kind: "closed",
      text: "장 마감 · 11/07 마감 기준",
    });

    renderWithQuery(
      <>
        <TopbarClock />
        <Freshness source={{ clock: { receivedAt: satClose, live: false }, content: <span>장 마감 · 11/07 마감 기준</span> }} />
      </>,
    );
    expect(screen.getByTestId("topbar-clock").textContent).toContain("장 마감");
    expect(screen.getByTestId("topbar-clock").textContent).not.toContain("휴장");
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("closed");
  });

  test("주말·공휴일 초기 로딩(receivedAt=null)에서는 data-tone=closed 대신 ok를 유지한다", () => {
    const sunMs = Date.parse("2026-12-06T19:11:00+09:00");
    vi.setSystemTime(sunMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    render(
      <Freshness source={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }} />,
    );
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");
  });
});

describe("F4·F22·F29·F30·F32·F15: 실제 MarketPage·PageFrame 연결 신선도 검증", () => {
  test("F29·F22: 실제 MarketPage에서 07:59:59→08:00:00 및 19:59:59→20:00:00 정시 전환 시 50ms 모순 없이 원샷으로 전환된다", async () => {
    installMarketPageShims();
    const fridayClose = kstSec("2026-11-06T19:59:47");
    vi.setSystemTime(Date.parse("2026-11-09T07:59:59+09:00"));
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });
    stubMarketFetch(({ pathname, url }) => {
      if (pathname === "/api/market-overview/index") {
        const market = (url.searchParams.get("market") ?? "kospi") as Market;
        return { body: makeIndexCard(market, "closed", fridayClose) };
      }
      return { body: {} };
    });

    const { client } = renderMarketPage();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const freshness = screen.getByRole("status", { name: "자료 신선도" });
      expect(freshness.getAttribute("data-tone")).toBe("closed");
      expect(freshness.textContent).toContain("장 마감 · 11/06 마감 기준");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("closed");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(freshness.getAttribute("data-tone")).toBe("stale");
      expect(freshness.textContent).toContain("받지 못함");
      expect(freshness.textContent).toContain("장전");
      expect(freshness.textContent).not.toContain("장 마감");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("preMarket");

      vi.setSystemTime(Date.parse("2026-11-09T19:59:59+09:00"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(freshness.getAttribute("data-tone")).toBe("closed");
      expect(freshness.textContent).toContain("장 마감 · 11/06 마감 기준");
      expect(freshness.textContent).not.toContain("받지 못함");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("closed");
    } finally {
      client.clear();
    }
  });

  test("F29: 영업일 장외(20:05)에 phase=closed·receivedAt=null 응답이어도 녹색 점(ok) 대신 closed를 표시한다", async () => {
    installMarketPageShims();
    vi.setSystemTime(Date.parse("2026-11-09T20:05:00+09:00"));
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });
    stubMarketFetch(({ pathname, url }) => {
      if (pathname === "/api/market-overview/index") {
        const market = (url.searchParams.get("market") ?? "kospi") as Market;
        return { body: makeIndexCard(market, "closed", null) };
      }
      return { body: {} };
    });

    const { client } = renderMarketPage();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const freshness = screen.getByRole("status", { name: "자료 신선도" });
      expect(freshness.getAttribute("data-tone")).toBe("closed");
      expect(freshness.textContent).toContain("장 마감 · 마지막 거래일 기준");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("closed");
    } finally {
      client.clear();
    }
  });

  test("F30·F32: 장중 캐시 존재 시 500 재조회 실패는 60초 이내에 failed를 노출하고, 세션 경계를 넘으면 data-phase도 새 세션에 맞춘다", async () => {
    installMarketPageShims();
    const startMs = Date.parse("2026-11-09T08:30:00+09:00");
    const receivedAt = Math.floor(startMs / 1000) - 5;
    vi.setSystemTime(startMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    let fail = false;
    stubMarketFetch(({ pathname, url }) => {
      if (pathname === "/api/market-overview/index") {
        if (fail) return { status: 500, body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } } };
        const market = (url.searchParams.get("market") ?? "kospi") as Market;
        return { body: makeIndexCard(market, "preMarket", receivedAt) };
      }
      return { body: {} };
    });

    const { client } = renderMarketPage();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const freshness = screen.getByRole("status", { name: "자료 신선도" });
      expect(freshness.getAttribute("data-tone")).toBe("ok");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("preMarket");

      fail = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: ["market-overview", "index"] });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(freshness.getAttribute("data-tone")).toBe("failed");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(freshness.getAttribute("data-tone")).toBe("stale");
      expect(freshness.textContent).toContain("받지 못함");

      vi.setSystemTime(Date.parse("2026-11-09T09:05:00+09:00"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(freshness.textContent).toContain("정규장");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("regular");

      vi.setSystemTime(Date.parse("2026-11-09T15:35:00+09:00"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(freshness.textContent).toContain("NXT 애프터");
      expect(freshness.querySelector("[data-phase]")?.getAttribute("data-phase")).toBe("afterMarket");
    } finally {
      client.clear();
    }
  });

  test("F15: PageFrame이 WIDE_TOPBAR_QUERY 경계를 넘어 리사이즈돼도 초기 적재 지연(stale) since가 초기화되지 않는다", () => {
    const media = installMarketPageShims(true);
    vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    render(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합" freshness={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );

    const before = screen.getByRole("status", { name: "자료 신선도" });
    expect(before.getAttribute("data-tone")).toBe("ok");

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("stale");
    expect(screen.getByRole("status", { name: "자료 신선도" }).textContent).toContain("받지 못함");

    act(() => {
      media.setWide(false);
    });
    const afterNarrow = screen.getByRole("status", { name: "자료 신선도" });
    expect(afterNarrow.closest(".page-frame-status-strip")).not.toBeNull();
    expect(afterNarrow.getAttribute("data-tone")).toBe("stale");
    expect(afterNarrow.textContent).toContain("받지 못함");
  });

  test("F4: 클라이언트 시계가 서버보다 120초 느릴 때 첫 HTTP Date 보정 직후 거짓 stale이 뜨지 않는다", () => {
    installMarketPageShims(true);
    const clientMs = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(clientMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });

    render(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합" freshness={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );

    act(() => {
      vi.advanceTimersByTime(100);
      useServerClock.getState().observe(new Date(clientMs + 120_100).toUTCString(), performance.now());
    });
    const freshness = screen.getByRole("status", { name: "자료 신선도" });
    expect(freshness.getAttribute("data-tone")).toBe("ok");
    expect(freshness.textContent).not.toContain("받지 못함");

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(freshness.getAttribute("data-tone")).toBe("stale");
    expect(freshness.textContent).toContain("받지 못함");
  });

  test("F4: MarketPage에서 61초 뒤 미캐시 범위(코스닥)로 전환해도 대기 첫 프레임에 즉시 stale이 뜨지 않는다", async () => {
    installMarketPageShims(true);
    const startMs = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(startMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });
    stubMarketFetch(({ pathname, url }) => {
      if (pathname === "/api/market-overview/index") {
        const market = (url.searchParams.get("market") ?? "kospi") as Market;
        if (market === "kosdaq") return new Promise<Response>(() => {});
        return { body: makeIndexCard("kospi", "regular", Math.floor(Date.now() / 1000) - 5) };
      }
      return { body: {} };
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/market?scope=kospi"]}>
          <div ref={setPageSlot} data-testid="test-page-slot" />
          <MarketPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const freshness = screen.getByRole("status", { name: "자료 신선도" });
      expect(freshness.getAttribute("data-tone")).toBe("ok");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(70_000);
      });

      fireEvent.click(screen.getByRole("button", { name: "코스닥" }));
      expect(freshness.getAttribute("data-tone")).toBe("ok");
      expect(freshness.textContent).toContain("자료를 기다립니다");
      expect(freshness.textContent).not.toContain("받지 못함");
    } finally {
      client.clear();
    }
  });

  test("F6: 평일 장중 /api/server-mode 실패(serverClosed=undefined)와 캐시 phase=closed에 500 재조회 실패가 겹치면 data-tone=failed를 표시한다", async () => {
    installMarketPageShims(true);
    const fridayClose = kstSec("2026-11-06T19:59:47");
    vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
    useServerModeStore.setState({ kind: "public", marketClosedToday: null });

    let fail = false;
    stubMarketFetch(({ pathname, url }) => {
      if (pathname === "/api/market-overview/index") {
        if (fail) return { status: 500, body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } } };
        const market = (url.searchParams.get("market") ?? "kospi") as Market;
        return { body: makeIndexCard(market, "closed", fridayClose) };
      }
      return { body: {} };
    });

    const { client } = renderMarketPage();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const freshness = screen.getByRole("status", { name: "자료 신선도" });
      expect(freshness.getAttribute("data-tone")).toBe("closed");

      fail = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: ["market-overview", "index"] });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(freshness.getAttribute("data-tone")).toBe("failed");
    } finally {
      client.clear();
    }
  });

  test("F8: Freshness는 렌더 중 performance.now()를 직접 읽지 않고 PageFrame이 대기 상태를 소유해 freshness 해제 뒤 재진입 시 타이머를 초기화한다", () => {
    const media = installMarketPageShims(true);
    vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
    useServerModeStore.setState({ kind: "public", marketClosedToday: false });
    const perfNowSpy = vi.spyOn(performance, "now");

    const { rerender } = render(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합" freshness={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );
    perfNowSpy.mockClear();

    rerender(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합" freshness={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );
    expect(perfNowSpy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("stale");

    act(() => {
      media.setWide(false);
    });
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("stale");

    rerender(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합">
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter>
        <div ref={setPageSlot} data-testid="test-page-slot" />
        <PageFrame title="시장 종합" freshness={{ clock: { receivedAt: null }, content: <span>자료를 기다립니다</span> }}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );
    expect(screen.getByRole("status", { name: "자료 신선도" }).getAttribute("data-tone")).toBe("ok");
  });
});

describe("F9: 위 막대 시계의 장 상태는 휴장 달력과 주말 open override를 반영한다", () => {
  test("평일 공휴일과 주말에는 휴장, 주말 open override에는 정규장을 보인다", () => {
    const holidayMs = Date.parse("2026-11-09T10:00:00+09:00");
    vi.setSystemTime(holidayMs);
    useServerModeStore.setState({ kind: "public", marketClosedToday: true });

    const { rerenderWithQuery } = renderWithQuery(<TopbarClock />);
    expect(screen.getByTestId("topbar-clock").querySelector(".topbar-clock-session")?.textContent).toBe("휴장");

    const satMs = Date.parse("2026-11-07T10:00:00+09:00");
    vi.setSystemTime(satMs);
    useServerModeStore.setState({ kind: "local", marketClosedToday: false });
    useRealtimeStore.setState({
      connection: { socket: "open", status: { realtime: "live", since: Math.floor(satMs / 1000), backfilling: false, marketClosedToday: false } },
    });
    rerenderWithQuery(<TopbarClock />);
    expect(screen.getByTestId("topbar-clock").querySelector(".topbar-clock-session")?.textContent).toBe("정규장");
  });
});
