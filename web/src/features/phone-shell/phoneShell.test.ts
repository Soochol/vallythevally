import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import {
  activePhoneMenuId,
  buildPhoneMenuItems,
  buildPhoneUrl,
  createScreenRegistry,
  createVisibilityGate,
  parsePhoneRoute,
  PHONE_PRIMARY_SCREENS,
  PHONE_SCREEN_NAMES,
  PHONE_VISIBILITY_GRACE_MS,
  screenNameFromGlobPath,
  usePhoneShellStore,
} from "./index";

describe("폰 주소 파싱과 직렬화", () => {
  it("화면 · 종목 · 차트 · 수급을 쿼리 주소로 왕복 변환한다", () => {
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

    const chartUrl = buildPhoneUrl({ kind: "chart", symbol: "005930", section: "trades" });
    expect(parsePhoneRoute(chartUrl.slice(chartUrl.indexOf("?")), { hasHomeScreen: true })).toEqual({
      kind: "chart",
      symbol: "005930",
      section: "trades",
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
});

describe("폰 사이트 메뉴 모델", () => {
  it("pages.ts 기준으로 메뉴 순서를 만들고 운영은 공개 모드 운영자에게만 보인다", () => {
    const baseOrder = [
      "chart",
      "watch",
      "market",
      "heatmap",
      "etf",
      "community",
      "screener",
      "flow",
      "journal",
      "backtest",
    ];
    expect(buildPhoneMenuItems(false, { operator: false }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(false, { operator: true }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(true, { operator: false }).map((item) => item.id)).toEqual(baseOrder);
    expect(buildPhoneMenuItems(true, { operator: true }).map((item) => item.id)).toEqual([
      ...baseOrder,
      "ops",
    ]);
  });

  it("현재 페이지와 라우트에 따라 활성 메뉴 항목을 계산한다", () => {
    const homeRoute = { kind: "screen", screen: "home", section: null } as const;
    expect(activePhoneMenuId({ page: "workspace", route: homeRoute, screenerOpen: false })).toBeNull();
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
        route: { kind: "screen", screen: "me", section: null },
        screenerOpen: false,
      }),
    ).toBe("me");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "chart", symbol: "005930", section: null },
        screenerOpen: false,
      }),
    ).toBe("chart");
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "stock", symbol: "005930", section: null },
        screenerOpen: false,
      }),
    ).toBeNull();
    expect(
      activePhoneMenuId({
        page: "workspace",
        route: { kind: "flow", section: null },
        screenerOpen: false,
      }),
    ).toBe("flow");
    expect(activePhoneMenuId({ page: "market", route: homeRoute, screenerOpen: false })).toBe("market");
    expect(activePhoneMenuId({ page: "board", route: homeRoute, screenerOpen: false })).toBe("community");
    expect(activePhoneMenuId({ page: "ops", route: homeRoute, screenerOpen: false })).toBe("ops");
    expect(activePhoneMenuId({ page: "home", route: homeRoute, screenerOpen: false })).toBeNull();
  });
});

describe("화면 찾기 규약", () => {
  it("허용된 6개 화면 경로만 등록하고 알 수 없는 폴더는 무시한다", () => {
    expect(PHONE_SCREEN_NAMES).toEqual(["home", "watch", "explore", "me", "stock", "flow"]);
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

    const pcAfter = chartWindows(useLayoutStore.getState().layout)[0]!;
    expect(pcAfter.symbol).toBe(pcBefore.symbol);
    expect(pcAfter.period).toBe(pcBefore.period);
    expect(usePhoneShellStore.getState()).toMatchObject({
      symbol: "000660",
      period: "15m",
      lastMinute: "15m",
      density: "compact",
      lastScreen: "watch",
    });
  });

  it("watchListId는 vally.phone.state에 저장되고 복원된다", () => {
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
      expect(usePhoneShellStore.getState().watchListId).toBe("list-2");
      usePhoneShellStore.setState({ watchListId: null });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchListId).toBe("list-2");

      usePhoneShellStore.getState().setWatchListId(null);
      usePhoneShellStore.setState({ watchListId: "stale" });
      usePhoneShellStore.getState().hydrateFromStorage();
      expect(usePhoneShellStore.getState().watchListId).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
