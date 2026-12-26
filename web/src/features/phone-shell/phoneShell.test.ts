import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import {
  activePhoneMenuId,
  buildPhoneMenuGroups,
  buildPhoneMenuItems,
  buildPhoneUrl,
  createScreenRegistry,
  createVisibilityGate,
  DEFAULT_ETF_FUND_TAB,
  DEFAULT_ETF_TAB,
  DEFAULT_FLOW_TAB,
  DEFAULT_HEATMAP_TAB,
  DEFAULT_MARKET_TAB,
  DEFAULT_RANK_TAB,
  DEFAULT_SCREENER_TAB,
  DEFAULT_STOCK_SECTION,
  DEFAULT_WATCH_TAB,
  isPhoneEtfFundTabId,
  isPhoneEtfTabId,
  isPhoneFlowTabId,
  isPhoneHeatmapTabId,
  isPhoneMarketTabId,
  isPhoneRankTabId,
  isPhoneScreenerTabId,
  isPhoneStockSectionId,
  isPhoneWatchTabId,
  normalizeEtfFundTab,
  normalizeEtfTab,
  normalizeFlowTab,
  normalizeHeatmapTab,
  normalizeMarketTab,
  normalizePersistedWatchTab,
  normalizeRankTab,
  normalizeScreenerTab,
  normalizeStockSection,
  normalizeWatchTab,
  parsePhoneRoute,
  PHONE_ETF_FUND_TABS,
  PHONE_ETF_TABS,
  PHONE_FLOW_TABS,
  PHONE_HEATMAP_TABS,
  PHONE_MARKET_TABS,
  PHONE_PRIMARY_SCREENS,
  PHONE_RANK_TABS,
  PHONE_SCREEN_NAMES,
  PHONE_SCREENER_TABS,
  PHONE_VISIBILITY_GRACE_MS,
  PHONE_WATCH_TABS,
  resolvePhoneHeaderTitle,
  screenNameFromGlobPath,
  usePhoneShellStore,
} from "./index";

describe("폰 주소 파싱과 직렬화", () => {
  it("화면 · 종목 · 수급을 쿼리 주소로 왕복 변환하고 옛 ?screen=chart 주소를 종목 차트 탭으로 해석한다", () => {
    for (const screen of PHONE_PRIMARY_SCREENS) {
      const url = buildPhoneUrl({ kind: "screen", screen, section: null });
      const search = url.slice(url.indexOf("?"));
      expect(parsePhoneRoute(search, { hasHomeScreen: true })).toEqual({
        kind: "screen",
        screen,
        section: null,
      });
    }

    const stockUrl = buildPhoneUrl({ kind: "stock", symbol: "000660", section: "book", list: "005930,000660" });
    expect(parsePhoneRoute(stockUrl.slice(stockUrl.indexOf("?")), { hasHomeScreen: true })).toEqual({
      kind: "stock",
      symbol: "000660",
      section: "book",
      list: "005930,000660",
    });

    expect(parsePhoneRoute("?screen=chart&code=005930", { hasHomeScreen: true })).toEqual({
      kind: "stock",
      symbol: "005930",
      section: "chart",
    });
    expect(
      parsePhoneRoute("?screen=chart&code=005930&list=005930,000660", { hasHomeScreen: true }),
    ).toEqual({
      kind: "stock",
      symbol: "005930",
      section: "chart",
      list: "005930,000660",
    });

    const flowUrl = buildPhoneUrl({ kind: "flow", section: "whale" });
    expect(parsePhoneRoute(flowUrl.slice(flowUrl.indexOf("?")), { hasHomeScreen: true })).toEqual({
      kind: "flow",
      section: "whale",
    });
  });

  it("기본 경로와 레거시 ?tab= · ?symbol= 주소를 올바르게 해석한다", () => {
    expect(parsePhoneRoute("", { hasHomeScreen: true })).toEqual({
      kind: "screen",
      screen: "home",
      section: null,
    });
    expect(parsePhoneRoute("", { hasHomeScreen: true, opensChart: true })).toEqual({
      kind: "stock",
      symbol: null,
      section: "chart",
    });
    expect(parsePhoneRoute("?symbol=000660", { hasHomeScreen: true, opensChart: true })).toEqual({
      kind: "stock",
      symbol: "000660",
      section: "chart",
    });
    expect(parsePhoneRoute("?screen=watch", { hasHomeScreen: true, opensChart: true })).toEqual({
      kind: "screen",
      screen: "watch",
      section: null,
    });
    expect(parsePhoneRoute("", { hasHomeScreen: false })).toEqual({
      kind: "stock",
      symbol: null,
      section: null,
    });
    expect(parsePhoneRoute("?tab=watch&section=all", { hasHomeScreen: true })).toEqual({
      kind: "screen",
      screen: "watch",
      section: "all",
    });
    expect(parsePhoneRoute("?screen=explore&section=gainers", { hasHomeScreen: true })).toEqual({
      kind: "screen",
      screen: "rank",
      section: "gainers",
    });
    expect(parsePhoneRoute("?tab=explore", { hasHomeScreen: true })).toEqual({
      kind: "screen",
      screen: "rank",
      section: null,
    });
    expect(parsePhoneRoute("?tab=alerts", { hasHomeScreen: true })).toEqual({
      kind: "screen",
      screen: "home",
      section: null,
    });
    expect(parsePhoneRoute("?symbol=005930&period=5m", { hasHomeScreen: true })).toEqual({
      kind: "stock",
      symbol: "005930",
      section: null,
    });
  });

  it("종목 하단 탭 식별자를 검증하고 옛 section 이름을 정규화한다", () => {
    expect(DEFAULT_STOCK_SECTION).toBe("chart");
    expect(isPhoneStockSectionId("chart")).toBe(true);
    expect(isPhoneStockSectionId("talk")).toBe(false);
    expect(isPhoneStockSectionId("trades")).toBe(false);
    expect(normalizeStockSection("flow")).toBe("flow");
    expect(normalizeStockSection("community")).toBe("chart");
    expect(normalizeStockSection("talk")).toBe("chart");
    expect(normalizeStockSection("trades")).toBe("book");
    expect(normalizeStockSection("unknown")).toBe("chart");
    expect(normalizeStockSection(null)).toBe("chart");
  });

  it("관심종목과 순위 탭 식별자를 검증하고 편집 탭은 영속화 시 목록으로 되돌린다", () => {
    expect(PHONE_WATCH_TABS).toEqual(["list", "table", "map", "edit"]);
    expect(DEFAULT_WATCH_TAB).toBe("list");
    expect(isPhoneWatchTabId("table")).toBe(true);
    expect(isPhoneWatchTabId("edit")).toBe(true);
    expect(isPhoneWatchTabId("grid")).toBe(false);
    expect(normalizeWatchTab("map")).toBe("map");
    expect(normalizeWatchTab("edit")).toBe("edit");
    expect(normalizeWatchTab("unknown")).toBe("list");
    expect(normalizePersistedWatchTab("table")).toBe("table");
    expect(normalizePersistedWatchTab("map")).toBe("map");
    expect(normalizePersistedWatchTab("edit")).toBe("list");
    expect(normalizePersistedWatchTab(null)).toBe("list");

    expect(PHONE_RANK_TABS).toEqual(["tradeAmount", "gainers", "losers", "whale", "program"]);
    expect(DEFAULT_RANK_TAB).toBe("tradeAmount");
    expect(isPhoneRankTabId("whale")).toBe(true);
    expect(isPhoneRankTabId("unknown")).toBe(false);
    expect(normalizeRankTab("program")).toBe("program");
    expect(normalizeRankTab("unknown")).toBe("tradeAmount");
  });

  it("시장·히트맵·수급·ETF·ETF상세·스크리너 탭 식별자를 검증하고 알 수 없는 값은 기본값으로 정규화한다", () => {
    expect(PHONE_MARKET_TABS).toEqual(["flow", "rotation", "breadth"]);
    expect(DEFAULT_MARKET_TAB).toBe("flow");
    expect(isPhoneMarketTabId("rotation")).toBe(true);
    expect(isPhoneMarketTabId("unknown")).toBe(false);
    expect(normalizeMarketTab("breadth")).toBe("breadth");
    expect(normalizeMarketTab("unknown")).toBe("flow");
    expect(normalizeMarketTab(null)).toBe("flow");

    expect(PHONE_HEATMAP_TABS).toEqual(["board", "list"]);
    expect(DEFAULT_HEATMAP_TAB).toBe("board");
    expect(isPhoneHeatmapTabId("list")).toBe(true);
    expect(isPhoneHeatmapTabId("grid")).toBe(false);
    expect(normalizeHeatmapTab("list")).toBe("list");
    expect(normalizeHeatmapTab("unknown")).toBe("board");
    expect(normalizeHeatmapTab(undefined)).toBe("board");

    expect(PHONE_FLOW_TABS).toEqual(["whale", "program", "investors"]);
    expect(DEFAULT_FLOW_TAB).toBe("whale");
    expect(isPhoneFlowTabId("investors")).toBe(true);
    expect(isPhoneFlowTabId("unknown")).toBe(false);
    expect(normalizeFlowTab("program")).toBe("program");
    expect(normalizeFlowTab("unknown")).toBe("whale");
    expect(normalizeFlowTab(null)).toBe("whale");

    expect(PHONE_ETF_TABS).toEqual(["list", "flows", "accumulation"]);
    expect(DEFAULT_ETF_TAB).toBe("list");
    expect(isPhoneEtfTabId("accumulation")).toBe(true);
    expect(isPhoneEtfTabId("unknown")).toBe(false);
    expect(normalizeEtfTab("flows")).toBe("flows");
    expect(normalizeEtfTab("unknown")).toBe("list");
    expect(normalizeEtfTab(null)).toBe("list");

    expect(PHONE_ETF_FUND_TABS).toEqual(["holdings", "history", "shares"]);
    expect(DEFAULT_ETF_FUND_TAB).toBe("holdings");
    expect(isPhoneEtfFundTabId("shares")).toBe(true);
    expect(isPhoneEtfFundTabId("unknown")).toBe(false);
    expect(normalizeEtfFundTab("history")).toBe("history");
    expect(normalizeEtfFundTab("unknown")).toBe("holdings");
    expect(normalizeEtfFundTab(null)).toBe("holdings");

    expect(PHONE_SCREENER_TABS).toEqual(["results", "conditions", "saved"]);
    expect(DEFAULT_SCREENER_TAB).toBe("results");
    expect(isPhoneScreenerTabId("conditions")).toBe(true);
    expect(isPhoneScreenerTabId("unknown")).toBe(false);
    expect(normalizeScreenerTab("saved")).toBe("saved");
    expect(normalizeScreenerTab("unknown")).toBe("results");
    expect(normalizeScreenerTab(null)).toBe("results");
  });
});

describe("폰 사이트 메뉴 모델과 머리글 제목", () => {
  it("세 묶음 메뉴를 만들고 요청사항은 공개 모드 로그인 사용자에게, 운영은 운영자에게만 보인다", () => {
    const groups = buildPhoneMenuGroups(false, { operator: false });
    expect(groups.map((group) => ({ id: group.id, label: group.label, ids: group.items.map((item) => item.id) }))).toEqual([
      { id: "mine", label: "내 화면", ids: ["home", "watch", "journal"] },
      { id: "market", label: "시장 자료", ids: ["heatmap", "rank", "flow", "etf", "screener"] },
      { id: "other", label: "그 밖", ids: ["community", "chat", "backtest", "me"] },
    ]);

    const baseOrder = [
      "home",
      "watch",
      "journal",
      "heatmap",
      "rank",
      "flow",
      "etf",
      "screener",
      "community",
      "chat",
      "backtest",
      "me",
    ];
    expect(buildPhoneMenuItems(false, { operator: false }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(false, { operator: true, signedIn: true }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(true, { operator: false, signedIn: false }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(true, { operator: false, signedIn: true }).map((item) => item.id)).toEqual([
      "home",
      "watch",
      "journal",
      "heatmap",
      "rank",
      "flow",
      "etf",
      "screener",
      "community",
      "chat",
      "backtest",
      "requests",
      "me",
    ]);
    expect(buildPhoneMenuItems(true, { operator: true, signedIn: true }).map((item) => item.id)).toEqual([
      "home",
      "watch",
      "journal",
      "heatmap",
      "rank",
      "flow",
      "etf",
      "screener",
      "community",
      "chat",
      "backtest",
      "requests",
      "me",
      "ops",
    ]);
  });

  it("현재 페이지와 라우트에 따라 활성 메뉴 항목을 계산한다", () => {
    const homeRoute = { kind: "screen", screen: "home", section: null } as const;
    expect(activePhoneMenuId({ page: "workspace", route: homeRoute, screenerOpen: false })).toBe("home");
    expect(activePhoneMenuId({ page: "workspace", route: homeRoute, screenerOpen: true })).toBe("screener");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "screen", screen: "watch", section: null },
        screenerOpen: false,
      }),
    ).toBe("watch");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "screen", screen: "rank", section: null },
        screenerOpen: false,
      }),
    ).toBe("rank");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "screen", screen: "me", section: null },
        screenerOpen: false,
      }),
    ).toBe("me");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "screen", screen: "chat", section: null },
        screenerOpen: false,
      }),
    ).toBe("chat");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "stock", symbol: "005930", section: "chart" },
        screenerOpen: false,
      }),
    ).toBe("stock");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "flow", section: null },
        screenerOpen: false,
      }),
    ).toBe("flow");
    expect(activePhoneMenuId({ page: "market", route: homeRoute, screenerOpen: false })).toBe("home");
    expect(activePhoneMenuId({ page: "board", route: homeRoute, screenerOpen: false })).toBe("community");
    expect(activePhoneMenuId({ page: "requests", route: homeRoute, screenerOpen: false })).toBe("requests");
    expect(activePhoneMenuId({ page: "ops", route: homeRoute, screenerOpen: false })).toBe("ops");
    expect(activePhoneMenuId({ page: "home", route: homeRoute, screenerOpen: false })).toBeNull();
  });

  it("메뉴 이름과 일치하는 한 줄 머리글 제목을 반환한다", () => {
    const homeRoute = { kind: "screen", screen: "home", section: null } as const;
    expect(
      resolvePhoneHeaderTitle({ page: "workspace", route: homeRoute, pathname: "/", screenerOpen: false }),
    ).toEqual({ kind: "brand" });
    expect(
      resolvePhoneHeaderTitle({ page: "workspace", route: homeRoute, pathname: "/", screenerOpen: true }),
    ).toEqual({ kind: "title", title: "스크리너" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "screen", screen: "watch", section: null },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "관심종목" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "screen", screen: "rank", section: null },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "순위" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "screen", screen: "me", section: null },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "계정 · 설정" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "screen", screen: "chat", section: null },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "채팅" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "flow", section: null },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "시장 수급" });
    expect(
      resolvePhoneHeaderTitle({
        page: "workspace",
        route: { kind: "stock", symbol: "005930", section: "chart" },
        pathname: "/",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "종목" });
    expect(
      resolvePhoneHeaderTitle({ page: "market", route: homeRoute, pathname: "/market", screenerOpen: false }),
    ).toEqual({ kind: "brand" });
    expect(
      resolvePhoneHeaderTitle({ page: "heatmap", route: homeRoute, pathname: "/heatmap", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "히트맵" });
    expect(
      resolvePhoneHeaderTitle({ page: "etf", route: homeRoute, pathname: "/etf", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "ETF" });
    expect(
      resolvePhoneHeaderTitle({ page: "board", route: homeRoute, pathname: "/board", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "커뮤니티" });
    expect(
      resolvePhoneHeaderTitle({ page: "requests", route: homeRoute, pathname: "/requests", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "요청사항" });
    expect(
      resolvePhoneHeaderTitle({ page: "journal", route: homeRoute, pathname: "/journal", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "매매 복기" });
    expect(
      resolvePhoneHeaderTitle({
        page: "journal",
        route: homeRoute,
        pathname: "/journal/analytics",
        screenerOpen: false,
      }),
    ).toEqual({ kind: "title", title: "수익 분석" });
    expect(
      resolvePhoneHeaderTitle({ page: "backtest", route: homeRoute, pathname: "/backtest", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "백테스트" });
    expect(
      resolvePhoneHeaderTitle({ page: "ops", route: homeRoute, pathname: "/ops", screenerOpen: false }),
    ).toEqual({ kind: "title", title: "운영" });
  });
});

describe("화면 찾기 규약", () => {
  it("허용된 7개 화면 경로만 등록하고 알 수 없는 폴더는 무시한다", () => {
    expect(PHONE_SCREEN_NAMES).toEqual(["home", "watch", "find", "rank", "me", "chat", "stock", "flow"]);
    expect(screenNameFromGlobPath("../phone-home/screen.tsx")).toBe("home");
    expect(screenNameFromGlobPath("../phone-stock/screen.tsx")).toBe("stock");
    expect(screenNameFromGlobPath("../phone-unknown/screen.tsx")).toBeNull();
    expect(screenNameFromGlobPath("../phone-home/other.tsx")).toBeNull();

    const registry = createScreenRegistry({
      "../phone-home/screen.tsx": async () => ({ default: () => null }),
      "../phone-unknown/screen.tsx": async () => ({ default: () => null }),
    });
    expect(registry.has("home")).toBe(true);
    expect(registry.has("me")).toBe(false);
    expect(registry.names()).toEqual(["home"]);
    expect(registry.get("home")).toBe(registry.get("home"));
    expect(registry.get("me")).toBeNull();
  });
});

describe("화면 가시성 5초 구독 중단 게이트", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("숨김 5초 직전까지는 구독을 유지하고 5초에 끊으며 복귀 시 한 번만 재개한다", () => {
    const onSuspend = vi.fn();
    const onResume = vi.fn();
    const gate = createVisibilityGate({ onSuspend, onResume });

    gate.handleVisibility("hidden");
    vi.advanceTimersByTime(PHONE_VISIBILITY_GRACE_MS - 1);
    expect(gate.isLive()).toBe(true);
    expect(onSuspend).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(gate.isLive()).toBe(false);
    expect(onSuspend).toHaveBeenCalledTimes(1);

    gate.handleVisibility("visible");
    expect(gate.isLive()).toBe(true);
    expect(onResume).toHaveBeenCalledTimes(1);

    gate.handleVisibility("visible");
    expect(onResume).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("5초 안에 다시 보이면 중단하지 않고 복귀 콜백도 중복 호출하지 않는다", () => {
    const onSuspend = vi.fn();
    const onResume = vi.fn();
    const gate = createVisibilityGate({ onSuspend, onResume });

    gate.handleVisibility("hidden");
    vi.advanceTimersByTime(2000);
    gate.handleVisibility("visible");
    vi.advanceTimersByTime(5000);

    expect(gate.isLive()).toBe(true);
    expect(onSuspend).not.toHaveBeenCalled();
    expect(onResume).not.toHaveBeenCalled();
    gate.dispose();
  });
});

describe("폰 고유 상태 분리(Q5)", () => {
  it("폰 종목과 분봉 주기를 바꿔도 PC 작업 영역 레이아웃은 바뀌지 않는다", () => {
    useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
    const pcBefore = chartWindows(useLayoutStore.getState().layout)[0]!;

    usePhoneShellStore.getState().setSymbol("000660");
    usePhoneShellStore.getState().setPeriod("15m");
    usePhoneShellStore.getState().setDensity("compact");
    usePhoneShellStore.getState().setLastScreen("watch");
    usePhoneShellStore.getState().setLastStockQuote({
      symbol: "000660",
      name: "SK하이닉스",
      price: 214500,
      changeRate: 3.12,
    });

    const pcAfter = chartWindows(useLayoutStore.getState().layout)[0]!;
    expect(pcAfter.symbol).toBe(pcBefore.symbol);
    expect(pcAfter.period).toBe(pcBefore.period);
    expect(usePhoneShellStore.getState()).toMatchObject({
      symbol: "000660",
      period: "15m",
      lastMinute: "15m",
      density: "compact",
      lastScreen: "watch",
      lastStockQuote: {
        symbol: "000660",
        name: "SK하이닉스",
        price: 214500,
        changeRate: 3.12,
      },
    });
  });

  it("watchListId와 stockSection은 vally.phone.state에 저장되고 복원된다", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (key: string) => data.get(key) ?? null,
      key: (index: number) => [...data.keys()][index] ?? null,
      removeItem: (key: string) => data.delete(key),
      setItem: (key: string, value: string) => data.set(key, value),
    });
    try {
      usePhoneShellStore.getState().setWatchListId("list-2");
      usePhoneShellStore.getState().setStockSection("flow");
      expect(usePhoneShellStore.getState().watchListId).toBe("list-2");
      expect(usePhoneShellStore.getState().stockSection).toBe("flow");

      usePhoneShellStore.setState({ watchListId: null, stockSection: "chart" });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchListId).toBe("list-2");
      expect(usePhoneShellStore.getState().stockSection).toBe("flow");

      usePhoneShellStore.getState().setWatchListId(null);
      usePhoneShellStore.setState({ watchListId: "stale" });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchListId).toBeNull();

      usePhoneShellStore.getState().setWatchTab("table");
      usePhoneShellStore.getState().setRankTab("whale");
      expect(usePhoneShellStore.getState().watchTab).toBe("table");
      expect(usePhoneShellStore.getState().rankTab).toBe("whale");

      usePhoneShellStore.setState({ watchTab: "list", rankTab: "tradeAmount" });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchTab).toBe("table");
      expect(usePhoneShellStore.getState().rankTab).toBe("whale");

      usePhoneShellStore.getState().setWatchTab("map");
      usePhoneShellStore.setState({ watchTab: "list" });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchTab).toBe("map");

      usePhoneShellStore.getState().setWatchTab("edit");
      expect(usePhoneShellStore.getState().watchTab).toBe("edit");
      expect(JSON.parse(data.get("vally.phone.state")!).watchTab).toBe("list");
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchTab).toBe("list");

      data.set("vally.phone.state", JSON.stringify({ watchTab: "edit", rankTab: "gainers" }));
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchTab).toBe("list");
      expect(usePhoneShellStore.getState().rankTab).toBe("gainers");

      usePhoneShellStore.getState().setMarketTab("breadth");
      usePhoneShellStore.getState().setHeatmapTab("list");
      usePhoneShellStore.getState().setFlowTab("investors");
      usePhoneShellStore.getState().setEtfTab("accumulation");
      usePhoneShellStore.getState().setEtfFundTab("shares");
      usePhoneShellStore.getState().setScreenerTab("conditions");

      expect(usePhoneShellStore.getState()).toMatchObject({
        marketTab: "breadth",
        heatmapTab: "list",
        flowTab: "investors",
        etfTab: "accumulation",
        etfFundTab: "shares",
        screenerTab: "conditions",
      });

      usePhoneShellStore.setState({
        marketTab: "flow",
        heatmapTab: "board",
        flowTab: "whale",
        etfTab: "list",
        etfFundTab: "holdings",
        screenerTab: "results",
      });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState()).toMatchObject({
        marketTab: "breadth",
        heatmapTab: "list",
        flowTab: "investors",
        etfTab: "accumulation",
        etfFundTab: "shares",
        screenerTab: "conditions",
      });

      data.set(
        "vally.phone.state",
        JSON.stringify({
          marketTab: "invalid",
          heatmapTab: "invalid",
          flowTab: "invalid",
          etfTab: "invalid",
          etfFundTab: "invalid",
          screenerTab: "invalid",
        }),
      );
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState()).toMatchObject({
        marketTab: "flow",
        heatmapTab: "board",
        flowTab: "whale",
        etfTab: "list",
        etfFundTab: "holdings",
        screenerTab: "results",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
