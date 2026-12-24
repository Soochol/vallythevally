import { describe, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import type { BarRoute, FeedRoute } from "../feed/hubRoutes";
import type { QuoteEvent, WatchRoute } from "../feed/marketSocket";
import type { DirectEngine } from "../feed/router";
import { SeatWants } from "../feed/seats";
import { bindEnginePort, bindPublicWatchRoute, installPublicMarketRoutes, marketSocket, startRealtime } from "./realtime";
import { useServerModeStore } from "../api/serverMode";
import { usePersistStore } from "./persist";
import { useRealtimeStopsStore } from "./realtimeStops";

const fallbackFeeds: FeedRoute = { handles: () => true, subscribe: vi.fn(() => () => {}) };
const fallbackBars: BarRoute = { handles: () => true, subscribe: vi.fn(() => () => {}) };

const engine = (): DirectEngine => ({
  feed: { subscribe: vi.fn(() => () => {}) },
  presence: { direct: () => false, subscribe: () => () => {} },
  wants: new SeatWants(() => {}, { setTimer: () => 0, clearTimer: () => {} }),
});

describe("공개 모드 시세 조립", () => {
  test("직결이 꺼져 있으면 허브·REST 대체 라우터를 꽂는다", () => {
    const socket = { routeFeeds: vi.fn(), routeBars: vi.fn() };
    installPublicMarketRoutes(socket, { feeds: fallbackFeeds, bars: fallbackBars }, null);
    expect(socket.routeFeeds).toHaveBeenCalledWith(fallbackFeeds);
    expect(socket.routeBars).toHaveBeenCalledWith(fallbackBars);
  });

  test("직결이 켜져 있으면 직결 라우터를 꽂고, 자리가 없는 구독은 대체로 간다", () => {
    const socket = { routeFeeds: vi.fn(), routeBars: vi.fn() };
    const direct = engine();
    installPublicMarketRoutes(socket, { feeds: fallbackFeeds, bars: fallbackBars }, direct);
    const feeds = socket.routeFeeds.mock.calls[0]![0] as FeedRoute;
    const bars = socket.routeBars.mock.calls[0]![0] as BarRoute;
    expect(feeds).not.toBe(fallbackFeeds);
    expect(bars).not.toBe(fallbackBars);
    feeds.subscribe({ symbol: "005930", kind: "book" }, "s1", () => {});
    bars.subscribe({ symbol: "005930", venue: "combined", period: "1m" }, "s2", () => {});
    expect(fallbackFeeds.subscribe).toHaveBeenCalledTimes(1);
    expect(fallbackBars.subscribe).toHaveBeenCalledTimes(1);
  });

  test("bindPublicWatchRoute는 로그인 전에는 watch 경로를 비우고 로그인 시에만 허브·직결 구독을 연다", () => {
    const hub = { subscribe: vi.fn(() => () => {}) };
    const direct = engine();
    const socket = { routeWatch: vi.fn() };
    let status: AccountStatus | null = null;
    const listeners = new Set<(value: { status: AccountStatus | null }) => void>();
    const account = {
      getState: () => ({ status }),
      subscribe: (listener: (value: { status: AccountStatus | null }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      set: (next: AccountStatus | null) => {
        status = next;
        for (const listener of listeners) listener({ status });
      },
    };

    const stop = bindPublicWatchRoute(socket, hub, direct, account);
    expect(socket.routeWatch).toHaveBeenCalledTimes(1);
    expect(socket.routeWatch).toHaveBeenLastCalledWith(null);

    account.set({ state: "signed_out" });
    expect(socket.routeWatch).toHaveBeenCalledTimes(1);
    expect(hub.subscribe).not.toHaveBeenCalled();

    const signedIn: AccountStatus = {
      state: "signed_in",
      provider: "google",
      accountId: "acct-1",
      signedInAt: 1,
      sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    };

    account.set(signedIn);
    expect(socket.routeWatch).toHaveBeenCalledTimes(2);
    const watch = socket.routeWatch.mock.calls[1]![0] as WatchRoute;
    expect(watch).not.toBeNull();
    watch.watch(["005930"], "combined", () => {});
    expect(hub.subscribe).toHaveBeenCalledWith({ channel: "quote", venue: "combined", symbol: "005930" }, expect.any(Function), { tier: "watch" });

    account.set({ state: "signed_out" });
    expect(socket.routeWatch).toHaveBeenCalledTimes(3);
    expect(socket.routeWatch).toHaveBeenLastCalledWith(null);

    stop();
    account.set(signedIn);
    expect(socket.routeWatch).toHaveBeenCalledTimes(3);
  });
});

describe("엔진 포트 켜고 끄기", () => {
  const source = (state: AccountStatus["state"] | null) => {
    let status = state === null ? null : ({ state } as AccountStatus);
    const listeners = new Set<(value: { status: AccountStatus | null }) => void>();
    return {
      getState: () => ({ status }),
      subscribe: (listener: (value: { status: AccountStatus | null }) => void) => (listeners.add(listener), () => listeners.delete(listener)),
      set: (next: AccountStatus["state"]) => {
        status = { state: next } as AccountStatus;
        for (const listener of listeners) listener({ status });
      },
    };
  };

  test("로그인 상태가 되면 켜고, 로그아웃되면 끈다", () => {
    const runtime = { start: vi.fn(), stop: vi.fn() };
    const account = source("signed_out");
    const stop = bindEnginePort(runtime, account);
    expect(runtime.start).not.toHaveBeenCalled();
    account.set("signed_in");
    account.set("signed_in");
    expect(runtime.start).toHaveBeenCalledTimes(1);
    account.set("signed_out");
    expect(runtime.stop).toHaveBeenCalledTimes(1);
    account.set("signed_in");
    stop();
    expect(runtime.start).toHaveBeenCalledTimes(2);
    expect(runtime.stop).toHaveBeenCalledTimes(2);
  });

  test("이미 로그인된 채 시작하면 바로 켠다", () => {
    const runtime = { start: vi.fn(), stop: vi.fn() };
    bindEnginePort(runtime, source("signed_in"));
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  test("local 모드로 전환하면 routeBars와 routeFeeds를 null로 비우고 marketSocket.start()를 부른다", () => {
    const spies = [
      vi.spyOn(marketSocket, "routeBars").mockImplementation(() => {}),
      vi.spyOn(marketSocket, "routeFeeds").mockImplementation(() => {}),
      vi.spyOn(marketSocket, "routeWatch").mockImplementation(() => {}),
      vi.spyOn(marketSocket, "routeVi").mockImplementation(() => {}),
      vi.spyOn(marketSocket, "routeWhales").mockImplementation(() => {}),
      vi.spyOn(marketSocket, "start").mockImplementation(() => {}),
    ];
    try {
      startRealtime("local");
      expect(spies[0]).toHaveBeenCalledWith(null);
      expect(spies[1]).toHaveBeenCalledWith(null);
      expect(spies[2]).toHaveBeenCalledWith(null);
      expect(spies[3]).toHaveBeenCalledWith(null);
      expect(spies[4]).toHaveBeenCalledWith(null);
      expect(spies[5]).toHaveBeenCalledTimes(1);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("시세 허브가 켜져 있으면 local 시작과 public→local 복귀 모두 hubBars·hubFeeds를 유지한다", async () => {
    vi.resetModules();
    const hubSubs: string[] = [];
    const hubFeed = {
      subscribe: vi.fn((ref: { channel: string; venue: string; symbol: string }) => {
        hubSubs.push(`${ref.channel}|${ref.venue}|${ref.symbol}`);
        return () => {};
      }),
      watchLink: vi.fn(() => () => {}),
    };
    const readFeedHubUrl = vi.fn(() => "wss://rt.example.test/v1/feed");
    const startHubFeed = vi.fn(() => hubFeed);
    vi.doMock("../feed/config", () => ({ readFeedHubUrl }));
    vi.doMock("../feed/start", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../feed/start")>();
      return { ...actual, startHubFeed };
    });
    try {
      const mod = await import("./realtime");
      const startSpy = vi.spyOn(mod.marketSocket, "start").mockImplementation(() => {});
      const routeBarsSpy = vi.spyOn(mod.marketSocket, "routeBars");
      const routeFeedsSpy = vi.spyOn(mod.marketSocket, "routeFeeds");
      try {
        mod.startRealtime("local");
        expect(routeBarsSpy.mock.calls.at(-1)?.[0]).not.toBeNull();
        expect(routeFeedsSpy.mock.calls.at(-1)?.[0]).not.toBeNull();

        const stopBar = mod.marketSocket.subscribe({ symbol: "005930", venue: "combined", period: "1m" }, () => {});
        const stopFeed = mod.marketSocket.subscribeFeed({ symbol: "005930", kind: "trades" }, () => {});
        expect(hubSubs).toContain("bars|combined|005930");
        expect(hubSubs).toContain("trades|combined|005930");

        hubSubs.length = 0;
        mod.startRealtime("public");
        mod.startRealtime("local");
        expect(routeBarsSpy.mock.calls.at(-1)?.[0]).not.toBeNull();
        expect(routeFeedsSpy.mock.calls.at(-1)?.[0]).not.toBeNull();
        expect(hubSubs).toContain("bars|combined|005930");
        expect(hubSubs).toContain("trades|combined|005930");

        stopBar();
        stopFeed();
      } finally {
        startSpy.mockRestore();
        routeBarsSpy.mockRestore();
        routeFeedsSpy.mockRestore();
      }
    } finally {
      vi.doUnmock("../feed/config");
      vi.doUnmock("../feed/start");
      vi.resetModules();
    }
  });
});

test("예상체결가 이벤트는 실시간을 못 받는 종목 목록을 지우지 않고, 다시 연결은 지운다", () => {
  let emit: (event: QuoteEvent) => void = () => {};
  marketSocket.routeWatch({ watch: (_symbols, _venue, next) => (emit = next), stop: () => {} });
  const limited = () => [...useRealtimeStopsStore.getState().limitedQuotes];
  emit({ type: "watch_limited", symbols: ["000660"] });
  emit({ type: "expected_price", venue: "combined", symbol: "005930", price: 71_900, previousClose: 0, t: 1_795_000_001 });
  emit({ type: "expected_price_ended", symbol: "005930" });
  expect(limited()).toEqual(["000660"]);
  emit({ type: "resync" });
  expect(limited()).toEqual([]);
  marketSocket.routeWatch(null);
});

test("방문 중에 서버 모드가 바로잡혀도 차트만 연 방문자의 실시간 경로는 닫혀 있다", async () => {
  usePersistStore.getState().setPhase({ kind: "visitor" });
  useServerModeStore.setState({ kind: "public", visitorAccess: "charts" });
  const routeFeeds = vi.spyOn(marketSocket, "routeFeeds");
  const events = vi.fn();

  startRealtime("public");
  const stop = (routeFeeds.mock.lastCall![0] as FeedRoute).subscribe({ symbol: "005930", kind: "micro" }, "s1", events);
  await Promise.resolve();

  expect(events).not.toHaveBeenCalled();
  stop();
  routeFeeds.mockRestore();
  usePersistStore.getState().setPhase({ kind: "restoring" });
  useServerModeStore.setState({ kind: "local", visitorAccess: "closed" });
});
