import { describe, expect, test } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { MarketSocket, type QuoteEvent, type WatchRoute } from "./marketSocket";
import type { HubFeed } from "./client";
import { createConnectedFeedHarness } from "./feedTestHarness";
import type { HubEvent, StreamRef } from "./protocol";
import { hubWatchRoute, indexQuote } from "./quotes";

function fakeFeed() {
  const subs: { ref: StreamRef; handler: (event: HubEvent) => void; live: boolean }[] = [];
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const sub = { ref, handler, live: true };
      subs.push(sub);
      return () => {
        sub.live = false;
      };
    },
  };
  return { feed, subs };
}

describe("지수 현재가 변환", () => {
  test("centi 지수 값을 원·소수점 둘째 자리와 등락률로 바꾼다", () => {
    const quote = indexQuote("IDX:001", { atMs: 1_795_000_001_900, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 456_789 });
    expect(quote).toEqual({
      symbol: "IDX:001",
      price: 2543.21,
      change: -12.34,
      changeRate: (-1_234 / 255_555) * 100,
      volume: 456_789,
      t: 1_795_000_001,
      source: "realtime",
      venue: null,
    });
  });

  test("changeCenti가 null이면 직전 기준가를 쓰고 기준가가 없거나 0 이하이면 무시한다", () => {
    expect(indexQuote("IDX:001", { atMs: 1_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 10 })).toBeNull();
    expect(indexQuote("IDX:001", { atMs: 1_000, levelCenti: 100, changeCenti: 100, cumulativeVolume: 10 })).toBeNull();
    expect(indexQuote("IDX:001", { atMs: 2_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 20 }, 255_555)).toEqual({
      symbol: "IDX:001",
      price: 2544,
      change: -11.55,
      changeRate: (-1_155 / 255_555) * 100,
      volume: 20,
      t: 2,
      source: "realtime",
      venue: null,
    });
  });
});

describe("허브 관심종목 경로", () => {
  test("지수는 허브 index 채널로 구독하고 주식만 REST 폴링으로 넘긴다", () => {
    const { feed, subs } = fakeFeed();
    const restCalls: { symbols: readonly SymbolCode[]; venue: Venue }[] = [];
    const rest: WatchRoute = {
      watch: (symbols, venue) => {
        restCalls.push({ symbols: [...symbols], venue });
      },
      stop: () => {},
    };
    const emitted: QuoteEvent[] = [];
    const route = hubWatchRoute(feed, rest);

    route.watch(["005930", "IDX:001", "IDX:101", "IDX:001", "000660"], "combined", (event) => emitted.push(event));
    expect(subs.map((s) => s.ref)).toEqual([
      { channel: "index", venue: "combined", symbol: "IDX:001" },
      { channel: "index", venue: "combined", symbol: "IDX:101" },
    ]);
    expect(restCalls).toEqual([{ symbols: ["005930", "000660"], venue: "combined" }]);

    const kospi = subs[0]!;
    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 101, sequence: 1, body: { channel: "index", data: { atMs: 1_795_000_001_000, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 100 } } },
    });
    route.watch(["005930", "IDX:001"], "krx", (event) => emitted.push(event));
    expect(subs).toHaveLength(2);
    expect(subs[0]!.live).toBe(true);
    expect(subs[1]!.live).toBe(false);
    expect(restCalls.at(-1)).toEqual({ symbols: ["005930"], venue: "krx" });

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "delta", venue: "combined", symbol: 101, sequence: 2, body: { channel: "index", data: { atMs: 1_795_000_002_000, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 200 } } },
    });
    expect(emitted).toEqual([
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "IDX:001", price: 2543.21, change: -12.34, changeRate: (-1_234 / 255_555) * 100, volume: 100, t: 1_795_000_001, source: "realtime", venue: null }],
      },
      {
        type: "quotes",
        venue: "krx",
        quotes: [{ symbol: "IDX:001", price: 2544, change: -11.55, changeRate: (-1_155 / 255_555) * 100, volume: 200, t: 1_795_000_002, source: "realtime", venue: null }],
      },
    ]);

    route.watch(["IDX:001"], "nxt", (event) => emitted.push(event));
    expect(restCalls.at(-1)).toEqual({ symbols: [], venue: "nxt" });
    route.watch([], "nxt", (event) => emitted.push(event));
    expect(subs[0]!.live).toBe(false);
  });

  test("스냅샷 재수신이나 KST 날짜 변경 시 이전 기준가를 버리고, routeWatch 교체·해제 시 이전 구독과 REST 타이머를 정리한다", () => {
    const { feed, subs } = fakeFeed();
    let restStopped = 0;
    const rest: WatchRoute = {
      watch: () => {},
      stop: () => {
        restStopped += 1;
      },
    };
    const route = hubWatchRoute(feed, rest);
    const socket = new MarketSocket({ url: () => "ws://test/api/ws" });
    const received: QuoteEvent[] = [];
    socket.onQuotes((event) => received.push(event));
    socket.setWatch(["IDX:001", "005930"], "combined");
    socket.routeWatch(route);

    const kospi = subs[0]!;
    const day1 = Date.parse("2026-11-09T10:00:00+09:00");
    const day2 = Date.parse("2026-11-10T09:00:01+09:00");
    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "index", data: { atMs: day1, levelCenti: 250_000, changeCenti: 1_000, cumulativeVolume: 10 } } },
    });
    expect(received).toHaveLength(1);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "index", data: { atMs: day2, levelCenti: 255_000, changeCenti: null, cumulativeVolume: 20 } } },
    });
    expect(received).toHaveLength(1);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 3, body: { channel: "index", data: { atMs: day2 + 1_000, levelCenti: 255_000, changeCenti: 500, cumulativeVolume: 25 } } },
    });
    expect(received).toHaveLength(2);

    kospi.handler({
      type: "frame",
      stream: kospi.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 4, body: { channel: "index", data: { atMs: day2 + 2_000, levelCenti: 255_100, changeCenti: null, cumulativeVolume: 30 } } },
    });
    expect(received).toHaveLength(2);

    socket.routeWatch(null);
    expect(kospi.live).toBe(false);
    expect(restStopped).toBe(1);
  });

  test("무손실 숨김·복귀 뒤 캐시 하이드레이션이 와도 지수 baseCenti를 지우지 않고 후속 changeCenti:null 델타와 후발 탭을 정상 갱신한다", async () => {
    const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
    const day1 = Date.parse("2026-11-09T10:00:00+09:00");
    const h = createConnectedFeedHarness();
    const rest: WatchRoute = { watch: () => {}, stop: () => {} };
    const emitted: QuoteEvent[] = [];
    const route = hubWatchRoute(h.feed, rest);
    route.watch(["IDX:001"], "combined", (event) => emitted.push(event));
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...INDEX, symbolId: 10, epoch: 11 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "index", data: { atMs: day1, levelCenti: 250_000, changeCenti: 1_000, cumulativeVolume: 10 } } });
    h.push({ kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "index", data: { atMs: day1 + 1_000, levelCenti: 251_000, changeCenti: null, cumulativeVolume: 20 } } });

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...INDEX, symbolId: 12, epoch: 11 });
    h.push({ kind: "delta", venue: "combined", symbol: 12, sequence: 3, body: { channel: "index", data: { atMs: day1 + 2_000, levelCenti: 252_000, changeCenti: null, cumulativeVolume: 30 } } });

    expect(emitted.at(-1)).toEqual({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "IDX:001", price: 2520, change: 30, changeRate: (3_000 / 249_000) * 100, volume: 30, t: Math.floor((day1 + 2_000) / 1000), source: "realtime", venue: null }],
    });

    const lateTab = h.addTab();
    const lateEmitted: QuoteEvent[] = [];
    hubWatchRoute(lateTab.feed, rest).watch(["IDX:001"], "combined", (event) => lateEmitted.push(event));
    expect(lateEmitted).toEqual([
      {
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "IDX:001", price: 2520, change: 30, changeRate: (3_000 / 249_000) * 100, volume: 30, t: Math.floor((day1 + 2_000) / 1000), source: "realtime", venue: null }],
      },
    ]);
  });
});
