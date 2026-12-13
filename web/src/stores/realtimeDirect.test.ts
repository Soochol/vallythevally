import { describe, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { BarRoute, FeedRoute } from "../feed/legacy";
import type { DirectEngine } from "../feed/router";
import { SeatWants } from "../feed/seats";
import { bindEnginePort, installPublicMarketRoutes, marketSocket, startRealtime } from "./realtime";

const fallbackFeeds: FeedRoute = { handles: () => true, subscribe: vi.fn(() => () => {}) };
const fallbackBars: BarRoute = { handles: () => true, subscribe: vi.fn(() => () => {}) };

const engine = (): DirectEngine => ({
  feed: { subscribe: vi.fn(() => () => {}) },
  presence: { direct: () => false, subscribe: () => () => {} },
  wants: new SeatWants(() => {}, { setTimer: () => 0, clearTimer: () => {} }),
});

describe("공개 모드 시세 조립", () => {
  test("직결이 꺼져 있으면 지금처럼 허브·REST 대체 라우터를 그대로 꽂는다", () => {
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
});
